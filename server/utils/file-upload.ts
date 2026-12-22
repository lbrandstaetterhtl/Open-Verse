import fs from "node:fs";
import { randomBytes, randomInt } from "node:crypto";
import multer, { type Multer } from "multer";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import path from "node:path";
import sharp, { type Metadata } from "sharp";
import { logSecurityEvent } from "./logger";

// SEC-002: File Signature Verification Helper
export async function checkFileSignature(filepath: string, mimetype: string): Promise<boolean> {
    try {
        const buffer = Buffer.alloc(4100);
        const fd = await fs.promises.open(filepath, 'r');
        await fd.read(buffer, 0, 4100, 0);
        await fd.close();

        // Common signatures
        const signatures: Record<string, string[]> = {
            'image/jpeg': ['ffd8ff'],
            'image/png': ['89504e470d0a1a0a'],
            'image/gif': ['47494638'],
            'video/webm': ['1a45dfa3']
        };

        const hex = buffer.toString('hex', 0, 32); // Check first 32 bytes

        // SEC-FIX [SEC-007]: Strict offset check for MP4 atoms (usually starts at offset 4)
        // Offset 4 bytes = index 8 in hex string
        const ftypMatch = hex.slice(8, 16) === "66747970";
        if (mimetype === 'video/mp4' && ftypMatch) {
            return true;
        }

        // Check for WebP: RIFF (bytes 0-3) and WEBP (bytes 8-11)
        const riff = hex.slice(0, 8); // 4 bytes * 2 hex chars
        const webp = hex.slice(16, 24); // bytes 8-11
        if (mimetype === 'image/webp' && riff === '52494646' && webp === '57454250') {
            return true;
        }

        // Flatten and use strict prefix matching for other types
        const expectedSignatures = signatures[mimetype] || [];
        const matches = expectedSignatures.some(sig => hex.startsWith(sig));

        if (!matches) {
            console.warn(`[SEC] checkFileSignature: Signature mismatch for ${mimetype}. Header: ${hex.slice(0, 16)}...`);
            return false;
        }
        return true;
    } catch (error) {
        console.error("Error in checkFileSignature:", error);
        return false;
    }
}

/** Largest image or animation frame (width × height) that is decoded at all; stops decompression bombs (ATK-UPLOAD-3). */
export const MAX_IMAGE_PIXELS = 50_000_000;
/**
 * SEC-007: Largest animated GIF/WebP in total (width × height × frames). Decoding and re-encoding costs roughly
 * 30 ms CPU per megapixel, so this keeps one animation at a few seconds of work; e.g. 480×270 with 900 frames
 * or 1280×720 with 130 frames still fit. (The old budget of 1.5 gigapixels meant ~45 s of work per upload.)
 */
export const MAX_ANIMATION_PIXELS = 120_000_000;
/** SEC-007: one frame of an animation (huge single frames are what makes an animation expensive). */
export const MAX_ANIMATION_FRAME_PIXELS = 4096 * 4096;
/** SEC-007: frames per animation. */
export const MAX_ANIMATION_FRAMES = 1000;
/** SEC-007: a single sharp job is aborted after this many seconds (libvips stops the pipeline). */
const IMAGE_JOB_TIMEOUT_SECONDS = 15;
/**
 * SEC-007: at most this many image jobs run at the same time, the others wait in line. libuv has 4 threads
 * by default; leaving two free keeps file access, gzip and bcrypt (login) working while images are processed.
 */
const IMAGE_JOB_CONCURRENCY = 2;

/** Thrown by sanitizeImage: the upload is not a usable image. `code` tells the route which answer to give. */
export class ImageRejectedError extends Error {
    constructor(public code: "IMAGE_TOO_LARGE" | "INVALID_IMAGE", message: string) {
        super(message);
        this.name = "ImageRejectedError";
    }
}

let activeImageJobs = 0;
const waitingImageJobs: Array<() => void> = [];

/** SEC-007: runs one sharp job inside the global limit of IMAGE_JOB_CONCURRENCY parallel jobs. */
export async function runImageJob<T>(job: () => Promise<T>): Promise<T> {
    if (activeImageJobs < IMAGE_JOB_CONCURRENCY) {
        activeImageJobs++;
    } else {
        // The slot is handed over by the finishing job (activeImageJobs stays the same).
        await new Promise<void>((resolve) => waitingImageJobs.push(resolve));
    }
    try {
        return await job();
    } finally {
        const next = waitingImageJobs.shift();
        if (next) next();
        else activeImageJobs--;
    }
}

const isTimeout = (error: unknown) => /timeout/i.test(String((error as Error)?.message ?? ""));

// SEC-003: Image sanitization. Every image is decoded and re-encoded in its own format (so the file name's
// extension, and with it the served Content-Type, keeps matching the bytes — CONTENT-15 / ATK-UPLOAD-7).
// Re-encoding drops EXIF/XMP and anything appended to the image data (polyglots, ATK-UPLOAD-6), GIFs included.
// Throws ImageRejectedError when the file cannot be decoded (CONTENT-14) or is too large in pixels.
export async function sanitizeImage(filepath: string): Promise<void> {
    const ext = path.extname(filepath).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) {
        return; // not an image (videos are only signature-checked)
    }
    return runImageJob(() => sanitizeImageNow(filepath, ext));
}

async function sanitizeImageNow(filepath: string, ext: string): Promise<void> {
    const animated = ext === '.gif' || ext === '.webp';
    const tmpPath = `${filepath}.sanitized`;

    let meta: Metadata;
    try {
        meta = await sharp(filepath, { limitInputPixels: false }).metadata();
    } catch (error) {
        throw new ImageRejectedError("INVALID_IMAGE", `not a decodable image: ${(error as Error).message}`);
    }
    if (!meta.width || !meta.height) throw new ImageRejectedError("INVALID_IMAGE", "image without dimensions");
    // metadata() reports one frame: height is the page height (pageHeight, when present, is the same)
    const framePixels = meta.width * (meta.pageHeight ?? meta.height);
    const frames = animated ? Math.max(meta.pages ?? 1, 1) : 1;
    const totalPixels = framePixels * frames;
    if (framePixels > MAX_IMAGE_PIXELS) throw new ImageRejectedError("IMAGE_TOO_LARGE", `image has ${framePixels} pixels per frame`);
    if (frames > 1) {
        if (framePixels > MAX_ANIMATION_FRAME_PIXELS) throw new ImageRejectedError("IMAGE_TOO_LARGE", `animation frame has ${framePixels} pixels`);
        if (frames > MAX_ANIMATION_FRAMES) throw new ImageRejectedError("IMAGE_TOO_LARGE", `animation has ${frames} frames`);
        if (totalPixels > MAX_ANIMATION_PIXELS) throw new ImageRejectedError("IMAGE_TOO_LARGE", `animation has ${totalPixels} pixels`);
    }

    try {
        // Write to a temporary file first: sharp refuses to use the same file as input and output.
        // An animation is decoded as one tall image of all frames, so sharp's own limit is the total here
        // (each frame was checked against MAX_IMAGE_PIXELS above).
        let img = sharp(filepath, { limitInputPixels: animated ? Math.max(MAX_ANIMATION_PIXELS, MAX_IMAGE_PIXELS) : MAX_IMAGE_PIXELS, animated, failOn: "error" })
            .timeout({ seconds: IMAGE_JOB_TIMEOUT_SECONDS });
        if (ext === '.gif') {
            img = img.gif();
        } else if (ext === '.webp') {
            img = img.webp({ quality: 80, effort: 4, smartSubsample: true });
        } else if (ext === '.png') {
            img = img.rotate().png({ compressionLevel: 9 });
        } else {
            img = img.rotate().jpeg({ quality: 85, mozjpeg: true });
        }
        await img.toFile(tmpPath);
        await fs.promises.rename(tmpPath, filepath);
    } catch (error) {
        await fs.promises.unlink(tmpPath).catch(() => {});
        console.error(`[sanitizeImage] Failed to process ${filepath}:`, error);
        if (isTimeout(error)) throw new ImageRejectedError("IMAGE_TOO_LARGE", `image processing took longer than ${IMAGE_JOB_TIMEOUT_SECONDS} s`);
        throw new ImageRejectedError("INVALID_IMAGE", `image could not be re-encoded: ${(error as Error).message}`);
    }
}

// Ensure absolute uploads path
export const UPLOADS_DEST = path.join(process.cwd(), "uploads");
if (!fs.existsSync(UPLOADS_DEST)) {
    fs.mkdirSync(UPLOADS_DEST, { recursive: true });
}

// SEC-009: upload file names come from the CSPRNG (128 bit), not from the clock and a predictable generator.
const randomName = () => randomBytes(16).toString("hex");

export const POST_MEDIA_TYPES = ["image/jpeg", "image/png", "image/gif", "video/mp4", "video/webm"];
export const POST_MEDIA_MAX_BYTES = 50 * 1024 * 1024;

// SEC-007: uploads per account. Every upload costs disk I/O and an image job, so one account gets
// UPLOADS_PER_WINDOW multipart uploads per UPLOAD_WINDOW_MS (posts, profile images and theme backgrounds together)
// and at most UPLOADS_IN_FLIGHT at the same time (avatar and cover may be uploaded in parallel). Kept in memory,
// like the other per-account limits of this process.
const UPLOAD_WINDOW_MS = 15 * 60 * 1000;
const UPLOADS_PER_WINDOW = 20;
const UPLOADS_IN_FLIGHT = 2;
const uploadTimes = new Map<number, number[]>();
const uploadsInFlight = new Map<number, number>();

const pruneUploadTimes = setInterval(() => {
    const cutoff = Date.now() - UPLOAD_WINDOW_MS;
    uploadTimes.forEach((times, userId) => {
        const recent = times.filter((t) => t > cutoff);
        if (recent.length === 0) uploadTimes.delete(userId);
        else uploadTimes.set(userId, recent);
    });
}, UPLOAD_WINDOW_MS);
pruneUploadTimes.unref?.();

/** Counts the upload against the account's budget; answers 429 itself when the budget is used up. */
function uploadBudget(req: Request, res: Response, next: NextFunction) {
    const userId = (req.user as { id?: number } | undefined)?.id;
    // Not logged in (the route answers 401) or not a multipart body (multer does not read it): nothing to count.
    if (!userId || !req.is("multipart/form-data")) return next();
    const now = Date.now();
    const recent = (uploadTimes.get(userId) ?? []).filter((t) => t > now - UPLOAD_WINDOW_MS);
    const inFlight = uploadsInFlight.get(userId) ?? 0;
    if (recent.length >= UPLOADS_PER_WINDOW || inFlight >= UPLOADS_IN_FLIGHT) {
        uploadTimes.set(userId, recent);
        logSecurityEvent({ type: 'FILE_UPLOAD_REJECTED', details: { reason: 'Upload rate limit', userId, inFlight, recent: recent.length } });
        return res.status(429).json({ error: "Too many uploads, please wait a few minutes", code: "UPLOAD_RATE_LIMITED" });
    }
    recent.push(now);
    uploadTimes.set(userId, recent);
    uploadsInFlight.set(userId, inFlight + 1);
    let released = false;
    res.on("close", () => {
        if (released) return;
        released = true;
        const left = (uploadsInFlight.get(userId) ?? 1) - 1;
        if (left > 0) uploadsInFlight.set(userId, left);
        else uploadsInFlight.delete(userId);
    });
    next();
}

/** The parts of multer the routes use, with the per-account upload budget in front. */
export interface GuardedUpload {
    single(field: string): RequestHandler;
    any(): RequestHandler;
}

/**
 * SEC-008: limits of one multipart route. Every route gets limits for the file AND for text fields (count, size,
 * parts, header pairs); without them busboy reads any number of ~1 MB fields into memory.
 */
interface UploadPolicy {
    maxFileBytes: number;
    /** Text fields the route's form really has, with a little room. */
    maxFields: number;
    maxFieldBytes: number;
    /** 413 message for a body that cannot fit (the client translates it, see en/server.json). */
    tooLargeMessage: string;
    /** Answer multer errors here (400/413 JSON) instead of passing them to the route's error handling. */
    answerErrors?: boolean;
}

/** Room for boundaries and part headers on top of the file and the fields. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

function uploadLimits(policy: UploadPolicy) {
    return {
        fileSize: policy.maxFileBytes,
        files: 1,
        fields: policy.maxFields,
        fieldSize: policy.maxFieldBytes,
        parts: policy.maxFields + 1,
        headerPairs: 50,
    };
}

/** SEC-008: a body announced larger than file + fields + overhead is refused before it is read. */
function bodyTooLarge(req: Request, policy: UploadPolicy): boolean {
    const announced = Number(req.headers["content-length"]);
    const max = policy.maxFileBytes + policy.maxFields * policy.maxFieldBytes + MULTIPART_OVERHEAD_BYTES;
    return Number.isFinite(announced) && announced > max;
}

function removeReceivedFiles(req: Request) {
    const files = [...(req.file ? [req.file] : []), ...(Array.isArray(req.files) ? req.files : [])];
    for (const f of files) fs.promises.unlink(f.path).catch((err) => {
        if (err?.code !== "ENOENT") console.error("[upload] could not remove a rejected upload:", err);
    });
}

function createUpload(options: Omit<multer.Options, "limits">, policy: UploadPolicy): GuardedUpload {
    const upload: Multer = multer({ ...options, limits: uploadLimits(policy) });
    const guard = (inner: RequestHandler): RequestHandler => (req, res, next) => {
        if (req.is("multipart/form-data") && bodyTooLarge(req, policy)) {
            return res.status(413).json({ error: policy.tooLargeMessage, code: "FILE_TOO_LARGE" });
        }
        uploadBudget(req, res, () => inner(req, res, (err?: unknown) => {
            if (!err || !policy.answerErrors) return next(err);
            removeReceivedFiles(req);
            if (err instanceof multer.MulterError) {
                if (err.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: policy.tooLargeMessage, code: "FILE_TOO_LARGE" });
                return res.status(400).json({ error: "Invalid upload", code: err.code });
            }
            return res.status(400).json({ error: "Invalid upload", code: "INVALID_UPLOAD" });
        }));
    };
    return {
        single: (field) => guard(upload.single(field)),
        any: () => guard(upload.any()),
    };
}

/** A file whose MIME type is not accepted by the upload. */
export class UploadTypeError extends Error {
    constructor(public mimetype: string) {
        super(`file type not allowed: ${mimetype}`);
        this.name = "UploadTypeError";
    }
}

// Dedicated multer config for posts
export const postUpload = createUpload({
    storage: multer.diskStorage({
        destination: UPLOADS_DEST,
        filename: function (req, file, cb) {
            // SEC-001 FIX: Force extension based on MIME type
            let ext = '.bin';
            if (file.mimetype === 'image/jpeg') ext = '.jpg';
            else if (file.mimetype === 'image/png') ext = '.png';
            else if (file.mimetype === 'image/gif') ext = '.gif';
            else if (file.mimetype === 'video/mp4') ext = '.mp4';
            else if (file.mimetype === 'video/webm') ext = '.webm';

            if (ext === '.bin') {
                const err = new Error("Invalid file type");
                logSecurityEvent({ type: 'FILE_UPLOAD_REJECTED', details: { reason: 'Invalid extension/MIME (Post)', originalName: file.originalname, mime: file.mimetype } });
                return cb(err, "");
            }

            cb(null, `${randomName()}${ext}`);
        }
    }),
    fileFilter: (req, file, cb) => {
        if (POST_MEDIA_TYPES.includes(file.mimetype)) {
            cb(null, true);
        } else {
            // Rejected with an error (→ 400 INVALID_TYPE in routes/posts.ts) instead of being dropped silently,
            // which published the post without its media (CONTENT-16).
            cb(new UploadTypeError(file.mimetype));
        }
    },
}, {
    // One file per post (CONTENT-20). Fields: title, content, category, communityId. A field holds at most
    // POST_CONTENT_MAX (20 000) characters, i.e. up to 80 KB of UTF-8.
    maxFileBytes: POST_MEDIA_MAX_BYTES,
    maxFields: 8,
    maxFieldBytes: 96 * 1024,
    tooLargeMessage: "File too large (max. 50 MB)",
});

// Dedicated multer config for theme background images
export const themeBackgroundUpload = createUpload({
    storage: multer.diskStorage({
        destination: UPLOADS_DEST,
        filename: function (req, file, cb) {
            // Digits only: routes/themes.ts inserts the owner (theme-bg-u<id>-…) and checks this format. 12 random
            // digits (~40 bit) from the CSPRNG; the file is only served to its owner anyway (server/uploads-serving.ts).
            const uniqueSuffix = `${Date.now()}-${randomInt(100_000_000_000, 1_000_000_000_000)}`;

            let ext = '.bin';
            if (file.mimetype === 'image/jpeg') ext = '.jpg';
            else if (file.mimetype === 'image/png') ext = '.png';
            else if (file.mimetype === 'image/gif') ext = '.gif';
            else if (file.mimetype === 'image/webp') ext = '.webp';

            if (ext === '.bin') {
                const err = new Error("Invalid file type for theme background");
                logSecurityEvent({ type: 'FILE_UPLOAD_REJECTED', details: { reason: 'Invalid type (Theme BG)', originalName: file.originalname, mime: file.mimetype } });
                return cb(err, "");
            }

            cb(null, `theme-bg-${uniqueSuffix}${ext}`);
        }
    }),
    fileFilter: (req, file, cb) => {
        const allowedTypes = ["image/jpeg", "image/png", "image/gif", "image/webp"];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(null, false);
        }
    },
}, {
    // The form only has the file
    maxFileBytes: 5 * 1024 * 1024,
    maxFields: 4,
    maxFieldBytes: 1024,
    tooLargeMessage: "File too large (max. 5 MB)",
    answerErrors: true,
});
export const PROFILE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

// Dedicated multer config for user profile images (avatars, cover images)
export const profileUpload = createUpload({
    storage: multer.diskStorage({
        destination: UPLOADS_DEST,
        filename: function (req, file, cb) {
            let ext = '.bin';
            if (file.mimetype === 'image/jpeg') ext = '.jpg';
            else if (file.mimetype === 'image/png') ext = '.png';
            else if (file.mimetype === 'image/webp') ext = '.webp';

            if (ext === '.bin') {
                const err = new Error("Invalid file type for profile image");
                logSecurityEvent({ type: 'FILE_UPLOAD_REJECTED', details: { reason: 'Invalid type (Profile)', originalName: file.originalname, mime: file.mimetype } });
                return cb(err, "");
            }

            // SEC-009/SEC-030: the owner is part of the name (profile-u<id>-<random>), so an upload that is not
            // saved to the profile yet is shown to its owner only, and PATCH /api/profile accepts own files only.
            const userId = (req.user as { id?: number } | undefined)?.id;
            if (!userId) return cb(new Error("Profile image upload without a logged-in user"), "");
            cb(null, `profile-u${userId}-${randomName()}${ext}`);
        }
    }),
    fileFilter: (req, file, cb) => {
        const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(null, false);
        }
    },
}, {
    // Phone photos are often several MB; they are shrunk by processProfileImage afterwards. Field: type.
    maxFileBytes: PROFILE_IMAGE_MAX_BYTES,
    maxFields: 4,
    maxFieldBytes: 1024,
    tooLargeMessage: "File too large (max. 10 MB)",
});

// Final size of stored profile images. Avatars are square, covers keep their aspect ratio.
const PROFILE_IMAGE_SIZE = {
    avatar: { width: 512, height: 512, fit: "cover" as const },
    cover: { width: 1800, height: 1800, fit: "inside" as const },
};

/**
 * Turns an uploaded profile image into a stripped, resized WebP file next to the original and
 * deletes the original. Returns the new file name (inside the uploads folder).
 * Throws if the file is not a readable image.
 */
export async function processProfileImage(filepath: string, type: "avatar" | "cover"): Promise<string> {
    const { width, height, fit } = PROFILE_IMAGE_SIZE[type];
    const target = filepath.replace(/\.[^./\\]+$/, "") + ".webp";
    try {
        // SEC-007: same global job limit and timeout as sanitizeImage
        await runImageJob(() => sharp(filepath, { limitInputPixels: MAX_IMAGE_PIXELS })
            .timeout({ seconds: IMAGE_JOB_TIMEOUT_SECONDS })
            .rotate() // apply EXIF orientation, metadata is dropped on output
            .resize({ width, height, fit, position: "attention", withoutEnlargement: true })
            .webp({ quality: 82, effort: 4, smartSubsample: true })
            .toFile(target === filepath ? `${target}.tmp` : target));
        if (target === filepath) await fs.promises.rename(`${target}.tmp`, target);
        else await fs.promises.unlink(filepath).catch(() => {});
        return path.basename(target);
    } catch (error) {
        await fs.promises.unlink(filepath).catch(() => {});
        await fs.promises.unlink(`${target}.tmp`).catch(() => {});
        if (target !== filepath) await fs.promises.unlink(target).catch(() => {});
        throw error;
    }
}
