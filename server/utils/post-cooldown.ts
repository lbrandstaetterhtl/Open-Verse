// SEC-007: the posting cooldown is checked before an upload is processed, so a user in the cooldown cannot make
// the server decode and re-encode an image only to be told to wait. This is a cheap read-only pre-check; the
// binding check stays atomic with the insert (ContentStorage.createPostWithCooldown).
import { sql } from "drizzle-orm";
import { db, getSqlite } from "../db";

/** Seconds the author still has to wait before the next post (0 = may post now). */
export async function postCooldownRemaining(authorId: number, cooldownSeconds: number): Promise<number> {
  if (!(cooldownSeconds > 0) || !Number.isInteger(authorId)) return 0;
  const sqlite = getSqlite();
  let ageSeconds: number | null = null;
  if (process.env.USE_SQLITE === "true" && sqlite) {
    const last = sqlite.prepare("SELECT created_at FROM posts WHERE author_id = ? ORDER BY created_at DESC LIMIT 1").get(authorId) as
      | { created_at: string | number }
      | undefined;
    if (last) {
      const created = Number.isNaN(Number(last.created_at)) ? new Date(last.created_at).getTime() : Number(last.created_at) * 1000;
      ageSeconds = (Date.now() - created) / 1000;
    }
  } else {
    const result = await db.execute(
      sql`SELECT extract(epoch from (now() - max(created_at)))::float8 AS age FROM posts WHERE author_id = ${authorId}`,
    );
    const age = (result.rows?.[0] as { age: number | string | null } | undefined)?.age;
    ageSeconds = age === null || age === undefined ? null : Number(age);
  }
  if (ageSeconds === null || Number.isNaN(ageSeconds) || ageSeconds >= cooldownSeconds) return 0;
  return Math.max(1, Math.ceil(cooldownSeconds - ageSeconds));
}
