// SEC-009: /uploads/<name> with the access rules of the content the file belongs to (replaces the plain
// express.static of the whole folder).
//
//   post media          -> as the post: public post = everyone; private community / shadow-banned author =
//                          only who may read the post (canViewPost), with "Cache-Control: private, no-store"
//   profile / community image (users.*_url, communities.image_url) -> everyone
//   profile-u<id>-…, theme-bg-u<id>-…, older theme backgrounds in the viewer's themes, not referenced
//                       -> only their owner (preview before saving, theme backgrounds), "private"
//   anything else (deleted post, replaced or deleted profile image, deleted account, unknown name) -> 404
// Public files are cacheable for an hour (no longer "immutable" for a year), so a deletion also reaches caches.
//
// Mount after setupSession() (passport.initialize) and the ban check, before the client's static files:
//   app.use("/uploads", createUploadsHandler(sessionParser));
// The session is only loaded for files that are not public, so public images never touch the session store.
import fs from "node:fs";
import path from "node:path";
import passport from "passport";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { canViewPost } from "./utils/community-access";
import { isAccountBanned } from "./auth";
import { logger } from "./logger";
import { UPLOAD_NAME, findUploadRefs, ownerFromName, themeOfUserUses, uploadsDir } from "./db-maintenance/upload-files";

const CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

const CACHE = {
  public: "public, max-age=3600",
  /** Only for who may read the content right now (private community): no copy in any cache. */
  restricted: "private, no-store",
  /** Only for the owner (theme backgrounds, unsaved profile images): their browser may keep it. */
  owner: "private, max-age=3600",
} as const;
type Access = keyof typeof CACHE;

/** A request as seen by an anonymous visitor (decides whether a file may be cached publicly). */
const ANONYMOUS = { user: undefined, isAuthenticated: () => false } as unknown as Request;

function notFound(res: Response) {
  res.status(404).type("text/plain").send("Not found");
}

export function createUploadsHandler(sessionParser: RequestHandler): RequestHandler {
  const passportSession = passport.session();
  const dir = uploadsDir();

  /** Loads the session and the logged-in user (skipped for public files); account-banned users count as anonymous. */
  async function viewer(req: Request, res: Response): Promise<{ id: number } | undefined> {
    if (!req.session) {
      await new Promise<void>((resolve, reject) =>
        sessionParser(req, res, (err?: unknown) => (err ? reject(err) : passportSession(req, res, (e?: unknown) => (e ? reject(e) : resolve())))),
      );
    }
    const user = req.user as { id: number } | undefined;
    if (!user) return undefined;
    if (await isAccountBanned(user)) return undefined;
    return user;
  }

  async function decide(req: Request, res: Response, name: string): Promise<Access | null> {
    const refs = await findUploadRefs(name);
    if (refs.posts.length > 0) {
      for (const post of refs.posts) if (await canViewPost(ANONYMOUS, post)) return "public";
      const user = await viewer(req, res);
      if (!user) return null;
      for (const post of refs.posts) if (await canViewPost(req, post)) return "restricted";
      return null;
    }
    if (refs.publicImage) return "public";
    const owner = ownerFromName(name);
    const legacyThemeBackground = owner === null && name.startsWith("theme-bg-");
    if (owner === null && !legacyThemeBackground) return null;
    const user = await viewer(req, res);
    if (!user) return null;
    if (owner !== null) return user.id === owner ? "owner" : null;
    return (await themeOfUserUses(user.id, name)) ? "owner" : null;
  }

  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" && req.method !== "HEAD") return notFound(res);
    // req.path is not URL-decoded: "%2e%2e%2f…" and any other encoded name fails the pattern.
    const name = req.path.slice(1);
    if (!UPLOAD_NAME.test(name)) return notFound(res);
    const file = path.join(dir, name);
    try {
      const stat = await fs.promises.stat(file).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
        throw err;
      });
      if (!stat?.isFile()) return notFound(res);
      const access = await decide(req, res, name);
      if (!access) return notFound(res);

      // Uploaded files are never documents that run code
      res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data: blob:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", CACHE[access]);
      res.setHeader("Content-Type", CONTENT_TYPES[path.extname(name)]);
      res.setHeader("X-Accel-Buffering", "no");
      res.sendFile(file, { cacheControl: false, dotfiles: "deny", lastModified: true, etag: true }, (err) => {
        if (!err) return;
        if (!res.headersSent) return notFound(res);
        logger.debug(`Upload transfer ended early: ${name}`, { error: String(err) });
      });
    } catch (err) {
      logger.error("security", "Serving an upload failed", err, { name });
      next(err);
    }
  };
}
