import { randomBytes } from "node:crypto";
import { UserStorage } from "../storage/user-storage";
import { sendVerificationEmail, isEmailConfigured } from "../utils/email";
import { logger } from "../logger";

/**
 * Email verification (SEC-026): a 256-bit token per link, stored only as SHA-256, valid 24 h, redeemed once by
 * GET /api/verify-email. When the address changes, links sent to the old address stop working.
 */
const userStore = new UserStorage();
const TOKEN = /^[a-f0-9]{64}$/;
const TOKEN_TTL_MS = 24 * 3600 * 1000;

/** Sends a verification link to the account's current address, if email is configured. */
export async function sendEmailVerification(user: { id: number; email: string; username: string }): Promise<void> {
  if (!isEmailConfigured()) {
    logger.debug("Email not configured - no verification email sent", { userId: user.id });
    return;
  }
  const token = randomBytes(32).toString("hex");
  await userStore.createVerificationToken({ token, userId: user.id, expiresAt: new Date(Date.now() + TOKEN_TTL_MS) });
  await sendVerificationEmail(user.email, user.username, token);
}

/** The address of the account changed: old links are void, a new one goes to the new address. */
export async function restartEmailVerification(user: { id: number; email: string; username: string }): Promise<void> {
  await userStore.deleteVerificationTokensForUser(user.id);
  await sendEmailVerification(user);
}

/** Redeems a link token; true if it was valid (and is now used up) and the account's address is verified. */
export async function redeemEmailVerification(token: unknown): Promise<boolean> {
  if (typeof token !== "string" || !TOKEN.test(token)) return false;
  const userId = await userStore.consumeVerificationToken(token);
  if (!userId) return false;
  await userStore.verifyUserEmail(userId);
  return true;
}
