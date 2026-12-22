import type { Request, Response, NextFunction } from "express";
import { logger } from "../logger";
import { closeSessionSockets } from "../services/websocket";

/**
 * SEC-023: absolute session lifetime. The cookie (24 h) is renewed on every session change, so an active or
 * stolen session used once a day never ended. Every logged-in session now carries its start time
 * (`createdAt`) and ends SESSION_MAX_AGE_DAYS (default 30) after it, however active it is; the user then logs
 * in again. Sessions from before this change get the current time as their start on their next request.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function maxAgeMs(): number {
  const days = Number(process.env.SESSION_MAX_AGE_DAYS);
  return Number.isFinite(days) && days >= 1 ? Math.min(days, 365) * DAY_MS : 30 * DAY_MS;
}

type SessionTimes = { createdAt?: unknown };

/** True when the session is older than the absolute lifetime. A session without a start time is not (yet) expired. */
export function sessionTooOld(session: SessionTimes | null | undefined, now = Date.now()): boolean {
  return typeof session?.createdAt === "number" && now - session.createdAt > maxAgeMs();
}

export function sessionLifetime(req: Request, _res: Response, next: NextFunction) {
  const s = req.session as (typeof req.session & SessionTimes & { passport?: { user?: number } }) | undefined;
  const userId = s?.passport?.user;
  if (!s || userId === undefined) return next();
  const now = Date.now();
  const createdAt = typeof s.createdAt === "number" ? s.createdAt : now;
  if (typeof s.createdAt !== "number") {
    s.createdAt = createdAt;
  } else if (sessionTooOld(s, now)) {
    const sessionId = req.sessionID;
    logger.info("auth", "Session ended: absolute lifetime reached", { userId });
    return req.logout((err) => {
      if (err) return next(err);
      closeSessionSockets(userId, sessionId);
      next();
    });
  }
  // The cookie never outlives the session: at most the remaining lifetime (express-session renews it with
  // every session change).
  const remaining = createdAt + maxAgeMs() - now;
  if (s.cookie && remaining < DAY_MS) s.cookie.maxAge = Math.max(remaining, 1000);
  next();
}
