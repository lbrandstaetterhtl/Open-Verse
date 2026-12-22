import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { deviceIdFor } from "../middleware/ban-check";
import { FailureCounter } from "./failure-counter";

/**
 * Login throttling that a third party cannot turn against the account owner (SEC-001).
 *
 * The attacker picks the account name freely, so failures must not lock the account as such:
 *
 * - Per (account, source): 20 failures in 15 minutes lock this account for this source only. The source is
 *   the browser's device id when that browser has signed in to this account before ("known device", see
 *   below), otherwise the client address. An attacker locks only himself out.
 * - Per account: 30 failures in 15 minutes (from all sources together) lock the account for unknown devices.
 *   This bounds distributed password guessing (many addresses, SEC-004), but it never applies to a known
 *   device, so the real owner keeps signing in from a browser that signed in before. Only a first sign-in
 *   from a new browser has to wait while an attack is running.
 *
 * Known device: after a successful sign-in or registration the browser gets an HttpOnly cookie with an HMAC
 * (key: SESSION_SECRET) over account id and the browser's random `ov_device` id. It cannot be forged without
 * the secret, survives restarts (nothing is stored on the server) and is bound to that one browser.
 */
const WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_PAIR_MAX = 20;
export const LOGIN_ACCOUNT_MAX = 30;

const pairFailures = new FailureCounter(LOGIN_PAIR_MAX, WINDOW_MS);
const accountFailures = new FailureCounter(LOGIN_ACCOUNT_MAX, WINDOW_MS);

export const KNOWN_DEVICE_COOKIE = "ov_kd";
const MAX_KNOWN_ACCOUNTS = 5;
const KNOWN_DEVICE_MAX_AGE_MS = 180 * 24 * 3600 * 1000;
const ENTRY = /^(\d{1,10})\.([a-f0-9]{32})$/;

function deviceMac(userId: number, deviceId: string): string | undefined {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return undefined;
  return createHmac("sha256", secret).update(`ov-known-device|${userId}|${deviceId}`).digest("hex").slice(0, 32);
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eqAt = part.indexOf("=");
    if (eqAt >= 0 && part.slice(0, eqAt).trim() === name) {
      const raw = part.slice(eqAt + 1).trim();
      // The value is written by us and only holds [0-9a-f._]; anything else is not ours.
      return /^[0-9a-f._]{1,400}$/.test(raw) ? raw : undefined;
    }
  }
  return undefined;
}

function knownEntries(req: Request): string[] {
  return (readCookie(req, KNOWN_DEVICE_COOKIE) ?? "").split("_").filter((e) => ENTRY.test(e));
}

/** Whether this browser has signed in to the account before (valid HMAC for account + this browser's device id). */
export function isKnownDevice(req: Request, userId: number): boolean {
  const deviceId = deviceIdFor(req);
  const expected = deviceId ? deviceMac(userId, deviceId) : undefined;
  if (!deviceId || !expected) return false;
  const want = Buffer.from(expected);
  return knownEntries(req).some((entry) => {
    const m = ENTRY.exec(entry);
    return !!m && Number(m[1]) === userId && timingSafeEqual(Buffer.from(m[2]), want);
  });
}

/** Marks this browser (device id `deviceId`, just issued) as known for the account; keeps the last few accounts. */
export function rememberDevice(req: Request, res: Response, userId: number, deviceId: string): void {
  const mac = deviceMac(userId, deviceId);
  if (!mac) return;
  const others = knownEntries(req).filter((e) => ENTRY.exec(e)?.[1] !== String(userId));
  const value = [`${userId}.${mac}`, ...others].slice(0, MAX_KNOWN_ACCOUNTS).join("_");
  res.cookie(KNOWN_DEVICE_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: req.secure,
    maxAge: KNOWN_DEVICE_MAX_AGE_MS,
    path: "/",
  });
}

/** One login attempt: which account (by id for existing accounts, by name otherwise) from which source. */
export interface LoginAttempt {
  accountKey: string;
  pairKey: string;
  knownDevice: boolean;
}

/**
 * `accountKey` must name the account the attempt is for (e.g. `u:<id>`); `userId` is set for existing
 * accounts only (unknown names never have known devices, and are throttled exactly like existing ones).
 */
export function loginAttempt(req: Request, accountKey: string, userId?: number): LoginAttempt {
  const knownDevice = userId !== undefined && isKnownDevice(req, userId);
  const source = knownDevice ? `d:${deviceIdFor(req)}` : `ip:${req.ip || req.socket.remoteAddress || "unknown"}`;
  return { accountKey, pairKey: `${accountKey}|${source}`, knownDevice };
}

export function isLoginLocked(a: LoginAttempt): boolean {
  if (pairFailures.isLocked(a.pairKey)) return true;
  return !a.knownDevice && accountFailures.isLocked(a.accountKey);
}

export function recordLoginFailure(a: LoginAttempt): void {
  pairFailures.fail(a.pairKey);
  accountFailures.fail(a.accountKey);
}

export function recordLoginSuccess(a: LoginAttempt): void {
  pairFailures.reset(a.pairKey);
}
