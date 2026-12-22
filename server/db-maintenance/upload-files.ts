// SEC-009: which content an uploaded file belongs to, and the daily clean-up of files that belong to nothing.
//
// A file in uploads/ is referenced by
//   - posts.media_url (file name; older rows may hold "/uploads/<name>")     -> visible like the post
//   - users.avatar_url / cover_url / profile_picture_url ("/uploads/<name>") -> public profile image
//   - communities.image_url ("/uploads/<name>")                              -> public community image
//   - themes.colors (JSON, background.image.value = file name)               -> only the theme's owner
//   - tickets.attachments (JSON list)                                         -> kept, never served
// Deleting a post or an account, or replacing a profile image, removes the reference: from then on the file is
// no longer served (server/uploads-serving.ts). The clean-up below then moves such orphaned files (older than
// ORPHAN_GRACE_MS, so an upload that is not saved yet is left alone) into uploads/.quarantine/, where they are
// not reachable over HTTP, and deletes them from there after QUARANTINE_DAYS. To restore a file by mistake,
// move it back from uploads/.quarantine/ within that time.
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, getSqlite } from "../db";
import { logger } from "../logger";

export const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;
export const QUARANTINE_DAYS = 30;
const QUARANTINE_DIR_NAME = ".quarantine";
const DAY_MS = 24 * 60 * 60 * 1000;

/** File names this app writes into uploads/ (also the only names /uploads serves). */
export const UPLOAD_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,150}\.(?:jpe?g|png|gif|webp|mp4|webm)$/;
/** Upload file names inside free text / JSON (themes.colors, tickets.attachments). */
const UPLOAD_NAME_IN_TEXT = /[A-Za-z0-9][A-Za-z0-9_-]{0,150}\.(?:jpe?g|png|gif|webp|mp4|webm)/g;

export function uploadsDir(): string {
  return path.join(process.cwd(), "uploads");
}

const isSqlite = () => process.env.USE_SQLITE === "true" && !!getSqlite();

export interface UploadRefs {
  /** Posts that show the file */
  posts: Array<{ authorId: number; communityId: number | null }>;
  /** A profile image or community image: public */
  publicImage: boolean;
}

/** Everything that references this file (one query). */
export async function findUploadRefs(name: string): Promise<UploadRefs> {
  const url = `/uploads/${name}`;
  type Row = { kind: string; author_id: number | null; community_id: number | null };
  let rows: Row[];
  if (isSqlite()) {
    rows = getSqlite().prepare(`
      SELECT 'post' AS kind, author_id, community_id FROM (SELECT author_id, community_id FROM posts WHERE media_url IN (?, ?) LIMIT 50)
      UNION ALL SELECT 'image', NULL, NULL FROM (SELECT 1 FROM users WHERE avatar_url = ? OR cover_url = ? OR profile_picture_url = ? LIMIT 1)
      UNION ALL SELECT 'image', NULL, NULL FROM (SELECT 1 FROM communities WHERE image_url = ? LIMIT 1)`)
      .all(name, url, url, url, url, url) as Row[];
  } else {
    const result = await db.execute(sql`
      SELECT 'post' AS kind, author_id, community_id FROM (SELECT author_id, community_id FROM posts WHERE media_url IN (${name}, ${url}) LIMIT 50) p
      UNION ALL SELECT 'image', NULL, NULL FROM (SELECT 1 FROM users WHERE avatar_url = ${url} OR cover_url = ${url} OR profile_picture_url = ${url} LIMIT 1) u
      UNION ALL SELECT 'image', NULL, NULL FROM (SELECT 1 FROM communities WHERE image_url = ${url} LIMIT 1) c`);
    rows = result.rows as Row[];
  }
  return {
    posts: rows.filter((r) => r.kind === "post").map((r) => ({ authorId: Number(r.author_id), communityId: r.community_id === null ? null : Number(r.community_id) })),
    publicImage: rows.some((r) => r.kind === "image"),
  };
}

/** Does one of this user's themes use the file (older theme backgrounds carry no owner in their name)? */
export async function themeOfUserUses(userId: number, name: string): Promise<boolean> {
  if (isSqlite()) {
    return !!getSqlite().prepare("SELECT 1 FROM themes WHERE user_id = ? AND instr(colors, ?) > 0 LIMIT 1").get(userId, name);
  }
  const result = await db.execute(sql`SELECT 1 FROM themes WHERE user_id = ${userId} AND strpos(colors, ${name}) > 0 LIMIT 1`);
  return result.rows.length > 0;
}

/** Owner encoded in the file name (profile-u<id>-…, theme-bg-u<id>-…), if any. */
export function ownerFromName(name: string): number | null {
  const m = /^(?:profile|theme-bg)-u([1-9]\d{0,9})-/.exec(name);
  return m ? Number(m[1]) : null;
}

async function tableExists(table: string): Promise<boolean> {
  if (isSqlite()) {
    return !!getSqlite().prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  }
  const result = await db.execute(sql`SELECT to_regclass(${`public.${table}`}) AS t`);
  return !!(result.rows[0] as { t: string | null } | undefined)?.t;
}

async function textColumn(query: string): Promise<string[]> {
  if (isSqlite()) {
    return (getSqlite().prepare(query).all() as Array<{ v: string | null }>).map((r) => r.v ?? "").filter(Boolean);
  }
  const result = await db.execute(sql.raw(query));
  return (result.rows as Array<{ v: string | null }>).map((r) => r.v ?? "").filter(Boolean);
}

/** Names of all files some row still refers to. */
export async function referencedUploadNames(): Promise<Set<string>> {
  const names = new Set<string>();
  const addUrl = (v: string) => names.add(v.startsWith("/uploads/") ? v.slice("/uploads/".length) : v);
  for (const v of await textColumn("SELECT media_url AS v FROM posts WHERE media_url IS NOT NULL")) addUrl(v);
  for (const col of ["avatar_url", "cover_url", "profile_picture_url"]) {
    for (const v of await textColumn(`SELECT ${col} AS v FROM users WHERE ${col} LIKE '/uploads/%'`)) addUrl(v);
  }
  for (const v of await textColumn("SELECT image_url AS v FROM communities WHERE image_url LIKE '/uploads/%'")) addUrl(v);
  const inText = (text: string) => {
    for (const name of text.match(UPLOAD_NAME_IN_TEXT) ?? []) names.add(name);
  };
  for (const v of await textColumn("SELECT colors AS v FROM themes")) inText(v);
  if (await tableExists("tickets")) {
    for (const v of await textColumn("SELECT attachments AS v FROM tickets WHERE attachments IS NOT NULL")) inText(v);
  }
  return names;
}

export interface UploadSweepSummary {
  quarantined: number;
  deleted: number;
}

/**
 * Moves files nobody references (older than ORPHAN_GRACE_MS) into uploads/.quarantine/ and deletes quarantined
 * files after QUARANTINE_DAYS. Dot files and folders in uploads/ are left alone.
 */
export async function sweepOrphanUploads(now = new Date(), dir = uploadsDir()): Promise<UploadSweepSummary> {
  const summary: UploadSweepSummary = { quarantined: 0, deleted: 0 };
  if (!fs.existsSync(dir)) return summary;
  const quarantine = path.join(dir, QUARANTINE_DIR_NAME);

  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  const candidates: string[] = [];
  for (const e of entries) {
    if (!e.isFile() || e.name.startsWith(".")) continue;
    const stat = await fs.promises.stat(path.join(dir, e.name));
    if (now.getTime() - stat.mtimeMs > ORPHAN_GRACE_MS) candidates.push(e.name);
  }
  if (candidates.length > 0) {
    const referenced = await referencedUploadNames();
    for (const name of candidates) {
      if (referenced.has(name)) continue;
      // Re-check just before moving: the file may have been saved to a profile since the list was read.
      if (UPLOAD_NAME.test(name)) {
        const refs = await findUploadRefs(name);
        if (refs.posts.length > 0 || refs.publicImage) continue;
      }
      await fs.promises.mkdir(quarantine, { recursive: true, mode: 0o700 });
      const target = path.join(quarantine, name);
      await fs.promises.rename(path.join(dir, name), target);
      // The quarantine period starts now (rename keeps the upload time).
      await fs.promises.utimes(target, now, now);
      summary.quarantined++;
    }
  }

  if (fs.existsSync(quarantine)) {
    for (const e of await fs.promises.readdir(quarantine, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      const file = path.join(quarantine, e.name);
      const stat = await fs.promises.stat(file);
      if (now.getTime() - stat.mtimeMs > QUARANTINE_DAYS * DAY_MS) {
        await fs.promises.unlink(file);
        summary.deleted++;
      }
    }
  }
  if (summary.quarantined + summary.deleted > 0) {
    logger.info("db", `Upload clean-up: ${summary.quarantined} orphaned file(s) moved to uploads/${QUARANTINE_DIR_NAME}, ${summary.deleted} deleted after ${QUARANTINE_DAYS} days`, { ...summary });
  }
  return summary;
}
