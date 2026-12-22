import type { Request, Response, NextFunction } from "express";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { adminSettings } from "@shared/schema";
import { logger } from "../logger";
import { isStaffUser } from "./auth";
import { isStaffAssetPath, sendStaticNotFound } from "../staff-assets";
import { parseIpList } from "../services/settings";

/**
 * Admin IP allowlist (setting security.admin_ip_allowlist, comma/space separated; empty = off).
 *
 * SEC-012: it applies to the staff ACCOUNT, not to a URL prefix. Staff authority is spread over /api/admin,
 * /api/security, /api/reports, /api/tickets, content and community routes, the staff static files and the
 * WebSocket, so an admin or owner session from an address outside the list may use none of it: every staff
 * request is refused except reading the own account and logging out. Ordinary users are not affected.
 * When the setting cannot be read the answer is "not allowed" (fail closed).
 */

const normalize = (ip: string) => ip.trim().replace(/^::ffff:/i, "").toLowerCase();

/** The configured list (normalized); throws when it cannot be read. Read directly: no stale cache after a change. */
async function readAllowlist(): Promise<string[]> {
  const [row] = await db.select({ value: adminSettings.value }).from(adminSettings)
    .where(and(eq(adminSettings.category, "security"), eq(adminSettings.key, "admin_ip_allowlist")))
    .limit(1);
  // Same parsing as the validation of the setting (SEC-005), compared case-insensitively (IPv6)
  return parseIpList(row?.value).map(normalize);
}

/** Whether staff may act from `ip`. False when the allowlist cannot be read. */
export async function staffNetworkAllowed(ip: string | undefined): Promise<boolean> {
  try {
    const allowed = await readAllowlist();
    return allowed.length === 0 || (!!ip && allowed.includes(normalize(ip)));
  } catch (err) {
    logger.error("security", "admin_ip_allowlist could not be read; staff access refused", err);
    return false;
  }
}

/** Requests a staff session outside the allowlist may still make (so the client can show the account and sign out). */
const ALWAYS_ALLOWED = new Set(["/api/user", "/api/logout", "/api/csrf-token", "/api/public/settings"]);

export async function staffNetworkGuard(req: Request, res: Response, next: NextFunction) {
  const user = req.user;
  if (!user || !req.isAuthenticated?.() || !isStaffUser(user)) return next();
  if (ALWAYS_ALLOWED.has(req.path)) return next();
  if (await staffNetworkAllowed(req.ip)) return next();
  logger.warn("security", "Staff request from an address outside admin_ip_allowlist", { userId: user.id, ip: req.ip, path: req.path.slice(0, 200) });
  if (isStaffAssetPath(req.path)) return sendStaticNotFound(res);
  return res.status(403).json({ error: "Forbidden", code: "STAFF_NETWORK_FORBIDDEN" });
}
