import type {
  User,
  InsertUser} from "@shared/schema";
import {
  users,
  verificationTokens,
  followers,
} from "@shared/schema";
import { db, getSqlite } from "../db";
import { eq, and, sql, inArray } from "drizzle-orm";
import { hashToken } from "../db-maintenance/token-hash";
import { purgeAccountData } from "../db-maintenance/account-data";

/** Names/emails with control characters (e.g. NUL, which Postgres rejects) or absurd lengths can't exist. */
const isLookupValue = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 320 && !/[\u0000-\u001f\u007f]/.test(value);

/**
 * Case-insensitive lookups fold ASCII only (SEC-004): PostgreSQL lower() also folds Unicode look-alikes
 * (e.g. "İ" U+0130 to "i"), so "vİctim" would find "victim" and get its own login throttle key. Values with
 * other characters only match exactly.
 */
const isAscii = (value: string) => /^[\x20-\x7e]*$/.test(value);

/** Escapes LIKE wildcards so a search for "%" or "_" matches those characters literally. */
const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Which accounts follower lists/counts include (see shadowCountScope in utils/community-access.ts). */
type ShadowScope = { includeShadowBanned: boolean; viewerId?: number };
const countsAll = (scope?: ShadowScope) => !scope || scope.includeShadowBanned;
const viewerParam = (scope?: ShadowScope) => (scope?.viewerId && Number.isInteger(scope.viewerId) ? scope.viewerId : -1);
/** Postgres: the account in `column` is not shadow-banned, or is the viewer. */
const visibleAccount = (column: any, scope?: ShadowScope) =>
  sql`(${column} = ${viewerParam(scope)} OR NOT EXISTS (SELECT 1 FROM users su WHERE su.id = ${column} AND su.is_shadow_banned = 1))`;
/** SQLite: the same, `column` is trusted SQL text, one bound parameter (the viewer id). */
const visibleAccountSqlite = (column: string) =>
  `(${column} = ? OR NOT EXISTS (SELECT 1 FROM users su WHERE su.id = ${column} AND su.is_shadow_banned = 1))`;

export class UserStorage {
  async getUser(id: number): Promise<User | undefined> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const user = sqlite.prepare("SELECT * FROM users WHERE id = ?").get(id);
      if (!user) return undefined;

      return {
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      };
    }
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    if (!isLookupValue(username)) return undefined;
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const user = sqlite
        .prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE ORDER BY (username = ?) DESC, id LIMIT 1")
        .get(username, username);
      if (!user) return undefined;

      return {
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      };
    }
    // Case-insensitive ("Alice" and "alice" are the same account name); an exact match wins if old
    // data still holds case variants of one name.
    const [user] = await db
      .select()
      .from(users)
      .where(isAscii(username) ? sql`lower(${users.username}) = lower(${username})` : eq(users.username, username))
      .orderBy(sql`(${users.username} = ${username}) desc`, users.id)
      .limit(1);
    return user;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    if (!isLookupValue(email)) return undefined;
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const user = sqlite
        .prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE ORDER BY (email = ?) DESC, id LIMIT 1")
        .get(email, email);
      if (!user) return undefined;

      return {
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      };
    }
    // Case-insensitive: one mailbox, one account (A@X.test and a@x.test are the same address).
    const [user] = await db
      .select()
      .from(users)
      .where(isAscii(email) ? sql`lower(${users.email}) = lower(${email})` : eq(users.email, email))
      .orderBy(sql`(${users.email} = ${email}) desc`, users.id)
      .limit(1);
    return user;
  }

  async getUsersByIds(ids: number[]): Promise<User[]> {
    if (ids.length === 0) return [];
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const placeholders = ids.map(() => "?").join(",");
      const rows = sqlite
        .prepare(`SELECT * FROM users WHERE id IN (${placeholders})`)
        .all(...ids) as any[];
      return rows.map((user: any) => ({
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      }));
    }
    return db.select().from(users).where(inArray(users.id, ids));
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    const sqlite = getSqlite();
    const now = Math.floor(Date.now() / 1000);

    if (process.env.USE_SQLITE === "true" && sqlite) {
      const result = sqlite
        .prepare(
          "INSERT INTO users (username, password, email, created_at, karma, role, is_admin, verified, email_verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          insertUser.username,
          insertUser.password,
          insertUser.email,
          now,
          0,
          // Same fields the PostgreSQL path stores; public registration never passes them.
          (insertUser as any).role ?? "user",
          (insertUser as any).isAdmin ? 1 : 0,
          (insertUser as any).verified ? 1 : 0,
          (insertUser as any).emailVerified ? 1 : 0,
        );

      const user = sqlite
        .prepare("SELECT * FROM users WHERE id = ?")
        .get(result.lastInsertRowid);
      return {
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      };
    }

    const [user] = await db.insert(users).values(insertUser).returning();
    return user;
  }

  async updateUserProfile(
    id: number,
    profile: Partial<{
      username: string;
      email: string;
      profilePictureUrl: string;
      isAdmin: boolean;
      role: string;
      emailVerified: boolean;
      verified: boolean;
      karma: number;
      bio: string;
      displayName: string;
      avatarUrl: string;
      coverUrl: string;
      location: string;
      website: string;
      isPrivate: boolean;
    }>,
  ): Promise<User> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const fields = [];
      const values = [];

      for (const [key, value] of Object.entries(profile)) {
        // Map camelCase to snake_case for SQLite
        let dbKey = key;
        if (key === "profilePictureUrl") dbKey = "profile_picture_url";
        if (key === "emailVerified") dbKey = "email_verified";
        if (key === "isAdmin") dbKey = "is_admin";
        if (key === "displayName") dbKey = "display_name";
        if (key === "avatarUrl") dbKey = "avatar_url";
        if (key === "coverUrl") dbKey = "cover_url";
        if (key === "isPrivate") dbKey = "is_private";

        fields.push(`${dbKey} = ?`);
        if (typeof value === "boolean") {
          values.push(value ? 1 : 0);
        } else {
          values.push(value);
        }
      }

      values.push(id);
      sqlite
        .prepare(`UPDATE users SET ${fields.join(", ")} WHERE id = ?`)
        .run(...values);

      const user = sqlite.prepare("SELECT * FROM users WHERE id = ?").get(id);
      return {
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      };
    }

    // Map potential booleans in profile to integers for Postgres compatibility
    const mappedProfile: any = { ...profile };
    for (const key of Object.keys(mappedProfile)) {
      if (typeof mappedProfile[key] === 'boolean') {
        mappedProfile[key] = mappedProfile[key] ? 1 : 0;
      }
    }

    const [updatedUser] = await db
      .update(users)
      .set(mappedProfile)
      .where(eq(users.id, id))
      .returning();
    return updatedUser;
  }

  async updateUserPassword(id: number, password: string): Promise<User> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      sqlite.prepare("UPDATE users SET password = ? WHERE id = ?").run(password, id);
      const user = sqlite.prepare("SELECT * FROM users WHERE id = ?").get(id);
      return {
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      };
    }

    const [user] = await db
      .update(users)
      .set({ password })
      .where(eq(users.id, id))
      .returning();
    return user;
  }

  async updateUserKarma(id: number, karma: number): Promise<void> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      sqlite
        .prepare("UPDATE users SET karma = karma + ? WHERE id = ?")
        .run(karma, id);
      return;
    }

    await db
      .update(users)
      .set({ karma: sql`karma + ${karma}` })
      .where(eq(users.id, id));
  }

  async deleteUser(id: number): Promise<void> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      sqlite.prepare("DELETE FROM users WHERE id = ?").run(id);
      sqlite
        .prepare(
          "UPDATE global_stats SET value = value + 1 WHERE key = 'deleted_users_count'",
        )
        .run();
      return;
    }
    // Same clean-up as the admin delete: personal data of the account goes with it
    await db.transaction(async (tx: any) => {
      await purgeAccountData(tx, id);
      await tx.delete(users).where(eq(users.id, id));
    });
  }

  // Verification Tokens (stored as SHA-256 hashes, server/db-maintenance/token-hash.ts: a database dump
  // holds no usable token; the clear token only exists in the email link)
  async createVerificationToken(token: {
    token: string;
    userId: number;
    expiresAt: Date;
  }): Promise<void> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      sqlite
        .prepare(
          "INSERT INTO verification_tokens (token, user_id, expires_at) VALUES (?, ?, ?)",
        )
        .run(hashToken(token.token), token.userId, token.expiresAt.toISOString());
      return;
    }
    await db.insert(verificationTokens).values({ ...token, token: hashToken(token.token) });
  }

  async getVerificationToken(token: string): Promise<
    | {
        token: string;
        userId: number;
        expiresAt: Date;
      }
    | undefined
  > {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const data = sqlite
        .prepare("SELECT * FROM verification_tokens WHERE token = ?")
        .get(hashToken(token));
      if (!data) return undefined;
      return {
        token: data.token,
        userId: data.user_id,
        expiresAt: new Date(data.expires_at),
      };
    }
    const [data] = await db
      .select()
      .from(verificationTokens)
      .where(eq(verificationTokens.token, hashToken(token)));
    return data;
  }

  async deleteVerificationToken(token: string): Promise<void> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      sqlite.prepare("DELETE FROM verification_tokens WHERE token = ?").run(hashToken(token));
      return;
    }
    await db.delete(verificationTokens).where(eq(verificationTokens.token, hashToken(token)));
  }

  /**
   * Redeems an email verification token (SEC-026): it is deleted in the same statement that reads it, so it
   * works once, also for parallel clicks. Returns the account id if the token existed and had not expired.
   */
  async consumeVerificationToken(token: string): Promise<number | undefined> {
    const hashed = hashToken(token);
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const row = sqlite.transaction(() => {
        const found = sqlite.prepare("SELECT user_id, expires_at FROM verification_tokens WHERE token = ?").get(hashed);
        if (found) sqlite.prepare("DELETE FROM verification_tokens WHERE token = ?").run(hashed);
        return found;
      })();
      if (!row || !(new Date(row.expires_at).getTime() > Date.now())) return undefined;
      return Number(row.user_id);
    }
    const [row] = await db
      .delete(verificationTokens)
      .where(eq(verificationTokens.token, hashed))
      .returning({ userId: verificationTokens.userId, expiresAt: verificationTokens.expiresAt });
    if (!row || !(row.expiresAt instanceof Date) || row.expiresAt.getTime() <= Date.now()) return undefined;
    return row.userId;
  }

  /** Removes all outstanding verification links of an account (its address changed: they were sent elsewhere). */
  async deleteVerificationTokensForUser(userId: number): Promise<void> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      sqlite.prepare("DELETE FROM verification_tokens WHERE user_id = ?").run(userId);
      return;
    }
    await db.delete(verificationTokens).where(eq(verificationTokens.userId, userId));
  }

  async verifyUserEmail(userId: number): Promise<void> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      sqlite.prepare("UPDATE users SET email_verified = 1 WHERE id = ?").run(userId);
      return;
    }
    await db
      .update(users)
      .set({ emailVerified: 1 })
      .where(eq(users.id, userId));
  }

  // Social
  async isFollowing(followerId: number, followingId: number): Promise<boolean> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const follow = sqlite
        .prepare(
          "SELECT 1 FROM followers WHERE follower_id = ? AND following_id = ?",
        )
        .get(followerId, followingId);
      return !!follow;
    }
    const [follow] = await db
      .select()
      .from(followers)
      .where(
        and(
          eq(followers.followerId, followerId),
          eq(followers.followingId, followingId),
        ),
      );
    return !!follow;
  }

  async followUser(followerId: number, followingId: number): Promise<void> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      sqlite
        .prepare(
          "INSERT OR IGNORE INTO followers (follower_id, following_id) VALUES (?, ?)",
        )
        .run(followerId, followingId);
      return;
    }
    await db
      .insert(followers)
      .values({ followerId, followingId })
      .onConflictDoNothing();
  }

  async unfollowUser(followerId: number, followingId: number): Promise<void> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      sqlite
        .prepare(
          "DELETE FROM followers WHERE follower_id = ? AND following_id = ?",
        )
        .run(followerId, followingId);
      return;
    }
    await db
      .delete(followers)
      .where(
        and(
          eq(followers.followerId, followerId),
          eq(followers.followingId, followingId),
        ),
      );
  }

  async getFollowers(userId: number, scope?: ShadowScope): Promise<User[]> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const shadow = countsAll(scope) ? "" : ` AND ${visibleAccountSqlite("f.follower_id")}`;
      const rows = sqlite
        .prepare(
          `SELECT u.* FROM users u INNER JOIN followers f ON f.follower_id = u.id WHERE f.following_id = ?${shadow}`,
        )
        .all(userId, ...(shadow ? [viewerParam(scope)] : [])) as any[];
      return rows.map((user: any) => ({
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      }));
    }
    const result = await db
      .select({ user: users })
      .from(followers)
      .innerJoin(users, eq(followers.followerId, users.id))
      .where(countsAll(scope) ? eq(followers.followingId, userId) : and(eq(followers.followingId, userId), visibleAccount(followers.followerId, scope)));
    return result.map((r: { user: User }) => r.user);
  }

  async getFollowing(userId: number, scope?: ShadowScope): Promise<User[]> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const shadow = countsAll(scope) ? "" : ` AND ${visibleAccountSqlite("f.following_id")}`;
      const rows = sqlite
        .prepare(
          `SELECT u.* FROM users u INNER JOIN followers f ON f.following_id = u.id WHERE f.follower_id = ?${shadow}`,
        )
        .all(userId, ...(shadow ? [viewerParam(scope)] : [])) as any[];
      return rows.map((user: any) => ({
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      }));
    }
    const result = await db
      .select({ user: users })
      .from(followers)
      .innerJoin(users, eq(followers.followingId, users.id))
      .where(countsAll(scope) ? eq(followers.followerId, userId) : and(eq(followers.followerId, userId), visibleAccount(followers.followingId, scope)));
    return result.map((r: any) => r.user);
  }

  async getFollowerCount(userId: number, scope?: ShadowScope): Promise<number> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const shadow = countsAll(scope) ? "" : ` AND ${visibleAccountSqlite("followers.follower_id")}`;
      const row = sqlite
        .prepare(`SELECT COUNT(*) as count FROM followers WHERE following_id = ?${shadow}`)
        .get(userId, ...(shadow ? [viewerParam(scope)] : [])) as { count: number };
      return row.count;
    }
    const result = await db
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(followers)
      .where(countsAll(scope) ? eq(followers.followingId, userId) : and(eq(followers.followingId, userId), visibleAccount(followers.followerId, scope)));
    return Number(result[0].count);
  }

  async getFollowingCount(userId: number, scope?: ShadowScope): Promise<number> {
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const shadow = countsAll(scope) ? "" : ` AND ${visibleAccountSqlite("followers.following_id")}`;
      const row = sqlite
        .prepare(`SELECT COUNT(*) as count FROM followers WHERE follower_id = ?${shadow}`)
        .get(userId, ...(shadow ? [viewerParam(scope)] : [])) as { count: number };
      return row.count;
    }
    const result = await db
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(followers)
      .where(countsAll(scope) ? eq(followers.followerId, userId) : and(eq(followers.followerId, userId), visibleAccount(followers.followingId, scope)));
    return Number(result[0].count);
  }

  async getMutualFollowers(userId1: number, userId2: number, scope?: ShadowScope): Promise<User[]> {
    if (!countsAll(scope)) {
      const all = await this.getMutualFollowers(userId1, userId2);
      return all.filter((u: any) => !u.isShadowBanned && !u.is_shadow_banned || u.id === scope!.viewerId);
    }
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      // Find following of userId1 that are followers of userId2
      const rows = sqlite.prepare(`
        SELECT u.* 
        FROM users u 
        INNER JOIN followers f1 ON f1.following_id = u.id 
        INNER JOIN followers f2 ON f2.follower_id = u.id 
        WHERE f1.follower_id = ? AND f2.following_id = ?
      `).all(userId1, userId2) as any[];

      return rows.map((user: any) => ({
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      }));
    }

    // Postgres path
    const result = await db
      .select({ user: users })
      .from(followers)
      .innerJoin(users, eq(followers.followingId, users.id))
      .where(
        and(
          eq(followers.followerId, userId1),
          sql`${users.id} IN (SELECT follower_id FROM followers WHERE following_id = ${userId2})`,
        ),
      );

    return result.map((r: { user: User }) => r.user);
  }

  /** Username substring search (case-insensitive, wildcards literal). Non-strings and control characters give []. */
  async searchUsers(query: string): Promise<User[]> {
    if (typeof query !== "string") return [];
    const q = query.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 50);
    if (!q) return [];
    const pattern = `%${escapeLike(q)}%`;
    const sqlite = getSqlite();
    if (process.env.USE_SQLITE === "true" && sqlite) {
      const rows = sqlite
        .prepare("SELECT * FROM users WHERE username LIKE ? ESCAPE '\\' LIMIT 10")
        .all(pattern) as any[];
      return rows.map((user: any) => ({
        ...user,
        emailVerified: Boolean(user.email_verified),
        isAdmin: Boolean(user.is_admin),
        verified: Boolean(user.verified),
        isPrivate: Boolean(user.is_private),
        createdAt: new Date(Number(user.created_at) * 1000),
      }));
    }
    return db
      .select()
      .from(users)
      .where(sql`${users.username} ILIKE ${pattern} ESCAPE '\\'`)
      .orderBy(sql`(lower(${users.username}) = lower(${q})) desc`, users.username)
      .limit(10);
  }
}
