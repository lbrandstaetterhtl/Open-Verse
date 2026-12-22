import type { Store, SessionData } from "express-session";
import { storage } from "../storage";
import { isAccountBanned } from "../auth";
import { passwordStamp } from "../utils/password-hash";
import { SettingsService } from "../services/settings";
import type { SocketInfo, SocketValidator } from "../services/websocket";
import { checkBans } from "./ban-check";
import { isStaffUser } from "./auth";
import { staffNetworkAllowed } from "./staff-network";
import { sessionTooOld } from "./session-lifetime";

/**
 * SEC-022: the checks a WebSocket must pass at the upgrade and again before every personal event and on every
 * heartbeat round. They mirror what an HTTP request with the same session goes through (deserializeUser, the
 * absolute lifetime (SEC-023), the idle timeout, banCheckMiddleware, the staff IP allowlist), so a socket loses access exactly when the HTTP
 * session does. A frozen account keeps its socket: freezing only blocks writes, and the socket only reads.
 */

type SessionFields = SessionData & { passport?: { user?: number | string }; authStamp?: string; lastSeen?: number; createdAt?: number };

export interface SocketDenial {
  status: 401 | 403;
  reason: string;
}

/** Idle timeout (setting security.session_timeout_minutes; same rule as the HTTP middleware in auth.ts). */
async function idleExpired(session: SessionFields, now: number): Promise<boolean> {
  const minutes = Number(await SettingsService.get("security", "session_timeout_minutes", 0)) || 0;
  return minutes > 0 && typeof session.lastSeen === "number" && now - session.lastSeen > Math.max(minutes, 5) * 60_000;
}

/** Why the session/client may not (any longer) have a socket for `userId`, or null. Database errors are thrown. */
export async function socketDenial(userId: number, session: SessionFields | null | undefined, client: SocketInfo): Promise<SocketDenial | null> {
  if (!session || Number(session.passport?.user) !== userId) return { status: 401, reason: "Session ended" };
  const user = await storage.getUser(userId);
  if (!user) return { status: 401, reason: "Account deleted" };
  if (session.authStamp !== passwordStamp(user.password)) return { status: 401, reason: "Session ended" };
  if (await isAccountBanned(user)) return { status: 401, reason: "Banned" };
  if (sessionTooOld(session) || (await idleExpired(session, Date.now()))) return { status: 401, reason: "Session expired" };
  const { denial } = await checkBans({ ip: client.ip ?? "", deviceId: client.deviceId, userId });
  if (denial) return { status: 403, reason: denial.code === "ACCOUNT_BANNED" ? "Banned" : "Access denied" };
  if (isStaffUser(user) && !(await staffNetworkAllowed(client.ip))) return { status: 403, reason: "Access denied" };
  return null;
}

function loadSession(store: Store, sid: string): Promise<SessionFields | null> {
  return new Promise((resolve, reject) => {
    store.get(sid, (err, session) => (err ? reject(err) : resolve((session as SessionFields | null | undefined) ?? null)));
  });
}

/** Re-validation of an open socket: its session is read again from the store (gone after logout/expiry/deletion). */
export function createSocketValidator(store: Store): SocketValidator {
  return async (userId, info) => {
    if (!info.sessionId) return "Session ended";
    const denial = await socketDenial(userId, await loadSession(store, info.sessionId), info);
    return denial ? denial.reason : null;
  };
}
