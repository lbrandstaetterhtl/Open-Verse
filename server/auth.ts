import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import type { Express, Request, Response, NextFunction } from "express";
import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { storage } from "./storage";
import { db } from "./db";
import type { User as SelectUser } from "@shared/schema";
import { bans, updateProfileSchema, updatePasswordSchema, insertUserSchema } from "@shared/schema";
import { sendEmailVerification, restartEmailVerification, redeemEmailVerification } from "./security/email-verification";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { activityLogger } from "./services/activity-logger";
import { SettingsService } from "./services/settings";
import { closeSessionSockets, closeUserSockets } from "./services/websocket";
import { logger } from "./logger";
import { hashPassword, verifyPassword, burnPasswordCheck, passwordStamp } from "./utils/password-hash";
import { toSelfUser } from "./utils/public-user";
import { activeBanCondition } from "./services/bulk-action-service";
import { issueDeviceId, deviceIdFor } from "./middleware/ban-check";
import { createHash } from "node:crypto";
import { FailureCounter } from "./security/failure-counter";
import { loginAttempt, isLoginLocked, recordLoginFailure, recordLoginSuccess, rememberDevice } from "./security/login-throttle";

import { sendValidationError, sendInternalError } from "./utils/http-errors";
declare global {
  namespace Express {
    interface User extends SelectUser {
      adminGroup?: import("@shared/schema").AdminGroup;
    }
  }
}

/** A new random CSRF token (stored in the session by GET /api/csrf-token and at login/registration). */
export const createCsrfToken = () => randomBytes(32).toString("hex");

export const validateCsrf = (req: any, res: any, next: any) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();

  const token = req.headers["x-csrf-token"];
  const sessionToken = (req.session as any)?.csrfToken;

  if (!token || !sessionToken || token !== sessionToken) {
    logger.securityEvent({
      type: "CSRF_FAILURE",
      ip: req.ip || req.socket.remoteAddress,
      severity: 'medium',
      details: { method: req.method, path: req.path },
    });
    // The client retries once with a fresh token when the body contains this text.
    return res.status(403).json({ error: "Invalid CSRF Token", code: "CSRF_INVALID" });
  }
  next();
};

// 5 wrong current passwords per account and hour on PATCH /api/profile/password
const passwordFailures = new FailureCounter(5, 60 * 60 * 1000);
// 5 attempts per account and hour to change the email to one that is already registered: the answer says
// that it is taken, so it must not become a way to test many addresses.
const emailConflicts = new FailureCounter(5, 60 * 60 * 1000);
/**
 * Registration answers "Email already registered" (SEC-037). It cannot look like a success: registration logs
 * the new account in at once, and hiding it would need a confirm-by-email registration flow. So the answer is
 * capped instead: an address that got it twice in an hour cannot register at all for the rest of the hour
 * (also not with a free email, so the block reveals nothing), and after 100 such answers site-wide in an hour
 * registration pauses for everyone (logged) - this bounds enumeration from many addresses.
 */
const emailTakenPerIp = new FailureCounter(2, 60 * 60 * 1000);
const emailTakenGlobal = new FailureCounter(100, 60 * 60 * 1000);
const EMAIL_TAKEN_ALL = "all";

/** What logs keep instead of a login name that matches no account (it is often a password typed into the wrong field). */
const UNKNOWN_ACCOUNT = "[unknown account]";
/** A short, non-reversible tag for a typed login name, so repeated attempts can still be correlated in the logs. */
const nameTag = (name: string) => createHash("sha256").update(name).digest("hex").slice(0, 12);

/** Throttle key for a login name that matches no account (existing accounts are keyed by id). */
const unknownNameKey = (username: unknown) =>
  `n:${typeof username === "string" ? username.trim().toLowerCase().slice(0, 64) : ""}`;

const LOGIN_LOCKED_MESSAGE = "Too many login attempts, please try again later";

/**
 * Login body (SEC-004). Account names are ASCII (usernameField); printable ASCII without spaces is accepted so
 * older names still work, but no Unicode: PostgreSQL lower() folds look-alikes such as "İ" onto "i".
 */
const loginBodySchema = z.object({
  username: z.string().trim().min(1).max(64).regex(/^[\x21-\x7e]+$/, "Invalid username"),
  password: z.string().min(1).max(1024),
});

/** The configured INITIAL_OWNER_USERNAME cannot be taken by public registration or a rename (squatting). */
function isReservedUsername(username: string): boolean {
  const owner = process.env.INITIAL_OWNER_USERNAME?.trim().toLowerCase();
  return !!owner && username.trim().toLowerCase() === owner;
}

/** "username" / "email" when a unique constraint on that column rejected a write, else null. */
function uniqueViolationField(err: any): "username" | "email" | null {
  const code = err?.code ?? err?.cause?.code;
  const text = `${err?.constraint ?? err?.cause?.constraint ?? ""} ${err?.detail ?? err?.cause?.detail ?? ""} ${err?.message ?? ""}`;
  const unique = code === "23505" || code === "SQLITE_CONSTRAINT_UNIQUE" || /UNIQUE constraint failed/i.test(text);
  if (!unique) return null;
  if (/email/i.test(text)) return "email";
  if (/username/i.test(text)) return "username";
  return null;
}

/**
 * Whether the account is banned: an active account ban in the bans table (not revoked, permanent or not yet
 * expired). Karma is reputation only (one dislike can make it negative); it no longer decides about bans.
 * A database error is thrown, not answered: callers fail that one request (login → 500, session → 500)
 * instead of treating the user as banned, which would end their session on a brief database hiccup.
 */
export async function isAccountBanned(user: { id: number }): Promise<boolean> {
  try {
    const rows = await db.select({ id: bans.id }).from(bans)
      .where(and(eq(bans.userId, user.id), eq(bans.banType, "account"), activeBanCondition()))
      .limit(1);
    return rows.length > 0;
  } catch (err) {
    logger.error("auth", "Ban check failed", err, { userId: user.id });
    throw err;
  }
}

/** Stores the logged-in user in a fresh session (new id: no session fixation) with a new CSRF token. */
function startSession(req: Request, user: { id: number; password: string }, cb: (err?: any) => void) {
  req.session.regenerate((err) => {
    if (err) return cb(err);
    const s = req.session as any;
    s.passport = { user: user.id };
    s.csrfToken = createCsrfToken();
    s.authStamp = passwordStamp(user.password);
    s.lastSeen = Date.now();
    // Start of the absolute session lifetime (SEC-023, middleware/session-lifetime.ts)
    s.createdAt = s.lastSeen;
    req.session.save(cb);
  });
}

/**
 * Session, passport and the per-session CSRF token. Must run before the ban check, maintenance mode and CSRF
 * validation, which in turn run before the auth routes (registerAuthRoutes).
 */
export function setupSession(app: Express, sessionParser: any, needsSession: (req: Request) => boolean = () => true) {
  const passportSession = passport.session();
  const onlyWithSession = (mw: any) => (req: Request, res: Response, next: NextFunction) => (needsSession(req) ? mw(req, res, next) : next());
  // Requests that never need a session (public static files, the app's HTML) do not touch the session store.
  app.use(onlyWithSession(sessionParser));
  app.use(passport.initialize());
  app.use(onlyWithSession(passportSession));

  // Idle timeout (setting security.session_timeout_minutes, 0 = off)
  app.use(async (req, _res, next) => {
    const s = req.session as any;
    if (!s?.passport?.user) return next();
    try {
      const minutes = Number(await SettingsService.get("security", "session_timeout_minutes", 0)) || 0;
      const now = Date.now();
      if (minutes > 0 && typeof s.lastSeen === "number" && now - s.lastSeen > Math.max(minutes, 5) * 60_000) {
        logger.info("auth", "Session ended after inactivity", { userId: s.passport.user });
        return req.logout((err) => next(err));
      }
      // Writing the session on every request would be expensive; once a minute is precise enough.
      if (typeof s.lastSeen !== "number" || now - s.lastSeen > 60_000) s.lastSeen = now;
    } catch (err) {
      logger.error("auth", "Idle timeout check failed", err);
    }
    next();
  });

  // The CSRF token is created lazily by GET /api/csrf-token (and at login/registration), not here: a
  // token in every new session would store a session row and set a cookie for every cookieless request.

  passport.use(
    new LocalStrategy({ passReqToCallback: true }, async (req, username, password, done) => {
      try {
        const user = await storage.getUserByUsername(username);
        // Throttling per (account, source) and per account for unknown devices, see security/login-throttle.ts.
        // A locked attempt is answered before any password check, for unknown names exactly as for accounts.
        const attempt = loginAttempt(req, user ? `u:${user.id}` : unknownNameKey(username), user?.id);
        if (isLoginLocked(attempt)) {
          logger.securityEvent({
            type: "ACCOUNT_LOCKED",
            ip: req.ip || req.socket.remoteAddress,
            severity: "high",
            details: { usernameTag: nameTag(attempt.accountKey) },
          });
          return done(null, false, { message: LOGIN_LOCKED_MESSAGE });
        }
        const deviceId = deviceIdFor(req);

        if (!user) {
          recordLoginFailure(attempt);
          // Same bcrypt cost as for an existing account, so the answer time does not reveal the username.
          await burnPasswordCheck(password);
          // The typed name is not stored: it is often a password typed into the wrong field.
          logger.authEvent({
            event: 'login_failed',
            username: UNKNOWN_ACCOUNT,
            reason: "User not found",
          });
          activityLogger.log({
            action: 'auth.login_failed',
            category: 'auth',
            description: `Fehlgeschlagener Login-Versuch (User not found)`,
            severity: 'warning',
            status: 'failure',
            metadata: { username: UNKNOWN_ACCOUNT, deviceId },
            req,
          });
          return done(null, false, { message: "Invalid username or password" });
        }

        const { isValid, needsRehash } = await verifyPassword(password, user.password);
        if (!isValid) {
          recordLoginFailure(attempt);
          logger.authEvent({
            event: 'login_failed',
            userId: user.id,
            username: user.username,
            reason: "Invalid password",
          });
          // Logged as an action of the (anonymous) source against the account, not as an action of the account:
          // anomaly detection and auto-punishment act on whoever sends the attempts, never on the target, which
          // the sender chooses freely (SEC-001).
          activityLogger.log({
            action: 'auth.login_failed',
            category: 'auth',
            description: `Fehlgeschlagener Login-Versuch für ${user.username}`,
            targetType: 'User',
            targetId: String(user.id),
            targetLabel: user.username,
            severity: 'warning',
            status: 'failure',
            metadata: { username: user.username, deviceId },
            req,
          });
          return done(null, false, { message: "Invalid username or password" });
        }

        // Account ban (bans table; temporary bans end once they expired). Only a browser that signed in to this
        // account before learns about the ban; anyone else gets the answer for a wrong password, so guessing the
        // password of a banned account does not reveal when the guess was right (SEC-036).
        if (await isAccountBanned(user)) {
          recordLoginFailure(attempt);
          logger.authEvent({
            event: 'login_failed',
            userId: user.id,
            username: user.username,
            reason: 'banned_karma',
          });
          return done(null, false, {
            message: attempt.knownDevice ? "Your account has been banned. Please contact support." : "Invalid username or password",
          });
        }
        recordLoginSuccess(attempt);

        // Transparently upgrade older hashes (scrypt, bcrypt without pre-hash) to the current scheme
        if (needsRehash) {
          try {
            const newHash = await hashPassword(password);
            await storage.updateUserPassword(user.id, newHash);
            user.password = newHash;
            logger.info('auth', `Upgraded password hash`, { username: user.username });
          } catch (migrateErr) {
            logger.error('auth', `Failed to upgrade password hash`, migrateErr, { username: user.username });
          }
        }

        return done(null, user);
      } catch (err) {
        logger.error('auth', "Login error", err);
        return done(err);
      }
    }),
  );

  passport.serializeUser((user, done) => {
    done(null, user.id);
  });

  passport.deserializeUser(async (req: Request, id: number, done: (err: any, user?: any) => void) => {
    try {
      const user = await storage.getUser(id);
      if (!user) {
        logger.warn('auth', "Session invalid: User not found", { userId: id });
        return done(null, false);
      }

      // Sessions remember the password hash they were created with: after a password change all older
      // sessions (other devices, stolen cookies) end.
      if ((req.session as any)?.authStamp !== passwordStamp(user.password)) {
        logger.info('auth', "Session invalid: password changed or session predates the check", { userId: id });
        return done(null, false);
      }

      // SEC-003 FIX: Check ban status
      if (await isAccountBanned(user)) {
        logger.warn('auth', "Session invalid: User is banned", { userId: id });
        return done(null, false); // Invalidate session
      }

      const { password: _password, ...sanitized } = user as any;

      // Enrich user with admin group if assigned
      if (user.adminGroupId) {
        try {
          const group = await storage.getAdminGroup(user.adminGroupId);
          if (group) {
            sanitized.adminGroup = group;
          }
        } catch (err) {
          logger.error('auth', "Failed to load admin group for user", err, { userId: id, groupId: user.adminGroupId });
        }
      }

      done(null, sanitized);
    } catch (err) {
      logger.error('auth', "Session error", err, { userId: id });
      done(err);
    }
  });
}

/** Login, registration, logout and the own-profile routes. Mount after ban check, maintenance mode and CSRF. */
export function registerAuthRoutes(app: Express) {
  // Per-IP limits (the address comes from X-Forwarded-For only for trusted proxies, see TRUST_PROXY)
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 20, // Limit each IP to 20 login attempts per window
    standardHeaders: false,
    legacyHeaders: false,
    message: "Too many login attempts, please try again later",
  });

  // SEC-FIX [SEC-002]: Rate limiting for sensitive operations
  const passwordChangeLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    max: 5, // Max 5 password change attempts per hour
    standardHeaders: false,
    legacyHeaders: false,
    message: "Too many password change attempts, please try again later",
  });

  const strictAuthLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    max: 5, // Max 5 registration attempts per IP per hour
    standardHeaders: false,
    legacyHeaders: false,
    message: "Too many registration attempts, please try again later",
  });

  app.post("/api/register", strictAuthLimiter, async (req, res) => {
    try {
      if ((await SettingsService.get("users", "registration_enabled", true)) === false) {
        return res.status(403).json({ error: "Registration is currently disabled", code: "REGISTRATION_DISABLED" });
      }

      const clientIp = req.ip || req.socket.remoteAddress || "unknown";
      if (emailTakenPerIp.isLocked(clientIp) || emailTakenGlobal.isLocked(EMAIL_TAKEN_ALL)) {
        return res.status(429).send("Too many registration attempts, please try again later");
      }
      const emailTaken = () => {
        emailTakenPerIp.fail(clientIp);
        emailTakenGlobal.fail(EMAIL_TAKEN_ALL);
        if (emailTakenGlobal.isLocked(EMAIL_TAKEN_ALL)) {
          logger.securityEvent({
            type: "REGISTRATION_PAUSED",
            ip: clientIp,
            severity: "high",
            details: { reason: "too many registrations with taken email addresses (enumeration)" },
          });
        }
        return res.status(400).send("Email already registered");
      };

      const parsed = insertUserSchema.safeParse(req.body);
      if (!parsed.success) return sendValidationError(res, parsed.error);
      const data = parsed.data;

      const existingUser = await storage.getUserByUsername(data.username);
      if (existingUser || isReservedUsername(data.username)) {
        return res.status(400).send("Username already exists");
      }

      const existingEmail = await storage.getUserByEmail(data.email);
      if (existingEmail) return emailTaken();

      let user;
      try {
        user = await storage.createUser({
          username: data.username,
          email: data.email,
          password: await hashPassword(data.password),
        });
      } catch (err) {
        // Two requests for the same name at the same time: the unique constraint decides
        const field = uniqueViolationField(err);
        if (field === "username") return res.status(400).send("Username already exists");
        if (field === "email") return emailTaken();
        throw err;
      }

      // Starting karma from the admin settings (never negative: negative karma means banned)
      const startKarma = Number(await SettingsService.get("users", "default_user_karma", 0)) || 0;
      if (startKarma > 0) {
        try {
          user = await storage.updateUserProfile(user.id, { karma: Math.min(startKarma, 1_000_000) });
        } catch (err) {
          logger.error('auth', "Failed to apply default karma", err, { userId: user.id });
        }
      }

      // SECURITY FIX [AUTH-003]: Do not auto-verify email on registration if SendGrid is available
      // It will be verified either by the link or by being manually set if NO SendGrid is used
      if (!process.env.SENDGRID_API_KEY) {
        await storage.verifyUserEmail(user.id);
      }

      // Add Default Theme for new user
      try {
        const defaultThemeColors = {
          light: {
            background: "0 0% 100%",
            foreground: "222 47% 11%",
            card: "0 0% 100%",
            cardForeground: "222 47% 11%",
            popover: "0 0% 100%",
            popoverForeground: "222 47% 11%",
            primary: "215 70% 50%",
            primaryForeground: "0 0% 98%",
            secondary: "210 40% 96%",
            secondaryForeground: "222 47% 11%",
            muted: "210 40% 96%",
            mutedForeground: "215 16% 47%",
            accent: "210 40% 96%",
            accentForeground: "222 47% 11%",
            destructive: "0 84% 60%",
            destructiveForeground: "0 0% 98%",
            border: "214 32% 91%",
            input: "214 32% 91%",
            ring: "215 70% 50%",
          },
          dark: {
            background: "222 47% 11%",
            foreground: "210 40% 98%",
            card: "222 47% 11%",
            cardForeground: "210 40% 98%",
            popover: "222 47% 11%",
            popoverForeground: "210 40% 98%",
            primary: "217 91% 60%",
            primaryForeground: "222 47% 11%",
            secondary: "217 33% 17%",
            secondaryForeground: "210 40% 98%",
            muted: "217 33% 17%",
            mutedForeground: "215 20% 65%",
            accent: "217 33% 17%",
            accentForeground: "210 40% 98%",
            destructive: "0 62% 30%",
            destructiveForeground: "210 40% 98%",
            border: "217 33% 17%",
            input: "217 33% 17%",
            ring: "217 91% 60%",
          },
        };
        await storage.createTheme(user.id, {
          name: "Default Blue",
          colors: JSON.stringify(defaultThemeColors),
        });
      } catch (themeError) {
        logger.error('system', "Failed to create default theme for new user", themeError, { userId: user.id });
        // Don't block registration
      }

      // Verification link (only when email is configured; redeemed by GET /api/verify-email)
      try {
        await sendEmailVerification(user);
      } catch (emailErr) {
        logger.error('system', "Error sending verification email", emailErr, { userId: user.id });
        // Continue with registration even if email fails
      }

      const created = user;
      startSession(req, created, (err) => {
        if (err) return sendInternalError(res, err, "auth session failed");
        rememberDevice(req, res, created.id, issueDeviceId(req, res));
        logger.authEvent({
          event: 'register',
          userId: created.id,
          username: created.username,
        });
        activityLogger.log({
          userId: created.id,
          userUsername: created.username,
          action: 'auth.register',
          category: 'auth',
          description: `Neuer Account registriert: ${created.username}`,
          severity: 'info',
          status: 'success',
          req
        }).catch(err => logger.error('system', 'auth.register log failed', err));
        res.status(201).json(toSelfUser(created));
      });
    } catch (err) {
      logger.error('auth', "Registration error", err);
      if (!res.headersSent) res.status(500).send("Registration failed");
    }
  });

  app.post("/api/login", authLimiter, (req, res, next) => {
    // Credentials only in the JSON body (SEC-004): passport-local would fall back to the query string, which
    // ends up in proxy logs. The body is validated strictly and passport only sees the validated values.
    if (req.query && ("username" in req.query || "password" in req.query)) {
      return res.status(400).json({ error: "Credentials must be sent in the request body", code: "CREDENTIALS_IN_QUERY" });
    }
    const parsed = loginBodySchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);
    req.body = parsed.data;

    passport.authenticate("local", (err: any, user: any, info: any) => {
      if (err) return next(err);
      if (!user) {
        if (info?.message === LOGIN_LOCKED_MESSAGE) return res.status(429).send(LOGIN_LOCKED_MESSAGE);
        return res.status(401).send(info?.message || "Invalid credentials");
      }

      startSession(req, user, (err) => {
        if (err) return next(err);
        rememberDevice(req, res, user.id, issueDeviceId(req, res));
        logger.authEvent({
          event: 'login',
          userId: user.id,
          username: user.username,
          ip: req.ip,
        });
        activityLogger.log({
          userId: user.id,
          action: 'auth.login',
          category: 'auth',
          description: `User ${user.username} hat sich eingeloggt`,
          targetType: 'User',
          targetId: String(user.id),
          targetLabel: user.username,
          severity: 'info',
          status: 'success',
          metadata: { method: 'password' },
          req,
        });
        res.json(toSelfUser(user));
      });
    })(req, res, next);
  });

  app.post("/api/logout", (req, res, next) => {
    const username = req.user?.username;
    const userId = req.user?.id;
    const sessionId = req.sessionID;
    req.logout((err) => {
      if (err) return next(err);
      req.session.destroy((err) => {
        if (err) return next(err);
        // Sockets opened with this session stop receiving the user's events
        if (sessionId) closeSessionSockets(userId, sessionId);
        logger.authEvent({
          event: 'logout',
          userId,
          username: username,
        });
        activityLogger.log({
          userId,
          action: 'auth.logout',
          category: 'auth',
          description: `User ${username} hat sich ausgeloggt`,
          severity: 'info',
          status: 'success',
          req
        });
        res.sendStatus(200);
      });
    });
  });

  // Link from the verification email (SEC-026): redeems the token once and returns to the app.
  app.get("/api/verify-email", async (req, res) => {
    let verified = false;
    try {
      verified = await redeemEmailVerification(req.query.token);
    } catch (err) {
      logger.error('auth', "Email verification failed", err);
    }
    res.redirect(302, `/?email_verified=${verified ? 1 : 0}`);
  });

  app.get("/api/user", (req, res) => {
    if (!req.isAuthenticated()) {
      logger.debug("Unauthenticated access attempt to /api/user");
      return res.sendStatus(401);
    }
    logger.trace(`User data requested for: ${req.user?.username}`);
    res.json(toSelfUser(req.user));
  });

  app.patch("/api/profile", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);

    try {
      const result = updateProfileSchema.safeParse(req.body);
      if (!result.success) return sendValidationError(res, result.error);

      const update: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(result.data)) if (v !== undefined) update[k] = v;
      if (Object.keys(update).length === 0) {
        return res.status(400).json({ error: "No valid fields provided for update", code: "NO_FIELDS" });
      }

      if (typeof update.username === "string" && update.username !== req.user!.username) {
        const existingUser = await storage.getUserByUsername(update.username);
        if ((existingUser && existingUser.id !== req.user!.id) || (!existingUser && isReservedUsername(update.username))) {
          return res.status(400).send("Username already taken");
        }
      }

      // Changing the email address (SEC-026): needs the current password (a taken-over session must not redirect
      // the account's contact address) and the new address starts unverified.
      let emailChanged = false;
      if (typeof update.email === "string" && update.email === req.user!.email) {
        delete update.email;
      } else if (typeof update.email === "string") {
        // Wrong current passwords count per session (SEC-023), so a stolen session cannot lock the owner's
        // own session out of the password/email change.
        const key = `${req.user!.id}:${req.sessionID}`;
        const accountKey = String(req.user!.id);
        if (passwordFailures.isLocked(key) || emailConflicts.isLocked(accountKey)) {
          return res.status(429).send("Too many attempts, please try again later");
        }
        const currentPassword = req.body?.currentPassword;
        if (typeof currentPassword !== "string" || !currentPassword || currentPassword.length > 1024) {
          return res.status(400).json({
            error: "Enter your current password to change the email address",
            code: "CURRENT_PASSWORD_REQUIRED",
          });
        }
        const account = await storage.getUser(req.user!.id);
        if (!account) return res.sendStatus(401);
        const { isValid } = await verifyPassword(currentPassword, account.password);
        if (!isValid) {
          passwordFailures.fail(key);
          return res.status(400).json({ error: "Current password is incorrect", code: "CURRENT_PASSWORD_INVALID" });
        }
        const existingEmail = await storage.getUserByEmail(update.email);
        if (existingEmail && existingEmail.id !== req.user!.id) {
          emailConflicts.fail(accountKey);
          return res.status(400).send("Email already registered");
        }
        update.emailVerified = 0;
        emailChanged = true;
      }
      if (Object.keys(update).length === 0) return res.json(toSelfUser(req.user));

      // Profile images must come from our own upload endpoint (or be cleared). An unchanged value
      // is always fine, so older accounts with other URLs can still save the rest of the form.
      for (const field of ["avatarUrl", "coverUrl", "profilePictureUrl"] as const) {
        const value = update[field];
        if (value === undefined || value === null || value === "" || value === (req.user as any)[field]) continue;
        if (typeof value !== "string" || !/^\/uploads\/[\w.-]+$/.test(value) || value.includes("..")) {
          return res.status(400).json({ error: "Invalid image URL", field });
        }
      }
      if (update.avatarUrl !== undefined) update.profilePictureUrl = update.avatarUrl;

      let updatedUser;
      try {
        updatedUser = await storage.updateUserProfile(req.user!.id, update as any);
      } catch (err) {
        const field = uniqueViolationField(err);
        if (field === "username") return res.status(400).send("Username already taken");
        if (field === "email") return res.status(400).send("Email already registered");
        throw err;
      }
      if (emailChanged) {
        try {
          await restartEmailVerification(updatedUser);
        } catch (emailErr) {
          logger.error('auth', "Verification email for the new address failed", emailErr, { userId: updatedUser.id });
        }
      }
      res.json(toSelfUser(updatedUser));
    } catch (err) {
      sendInternalError(res, err, "profile update failed");
    }
  });

  app.patch("/api/profile/password", passwordChangeLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const userId = req.user!.id;
    // Per session (SEC-023): a session gets 5 wrong current passwords per hour, independent of the address. Per
    // account, a thief with a stolen session could lock the owner out of the password change, the only way to
    // end the stolen session. A new session needs the password, so the thief cannot multiply the budget.
    const key = `${userId}:${req.sessionID}`;

    try {
      if (passwordFailures.isLocked(key)) {
        return res.status(429).send("Too many password change attempts, please try again later");
      }

      const result = updatePasswordSchema.safeParse(req.body);
      if (!result.success) return sendValidationError(res, result.error);

      const user = await storage.getUser(userId);
      if (!user) {
        return res.status(401).send("Unauthorized");
      }

      const { isValid } = await verifyPassword(result.data.currentPassword, user.password);
      if (!isValid) {
        passwordFailures.fail(key);
        return res.status(400).send("Current password is incorrect");
      }

      const updatedUser = await storage.updateUserPassword(userId, await hashPassword(result.data.newPassword));

      // Every other session ends (their stamp no longer matches); this one continues under a new id.
      startSession(req, updatedUser, (err) => {
        if (err) return sendInternalError(res, err, "password change session failed");
        closeUserSockets(userId, "Password changed");
        logger.authEvent({ event: 'password_change', userId, username: user.username } as any);
        res.json(toSelfUser(updatedUser));
      });
    } catch (err) {
      sendInternalError(res, err, "password change failed");
    }
  });
}
