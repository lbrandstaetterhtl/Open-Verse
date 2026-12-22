-- SEC-009: /uploads/<name> looks up the content a file belongs to on every request (posts.media_url, profile
-- image columns). Partial indexes keep these lookups off a sequential scan; rows without a file are not indexed.
-- Idempotent and safe for existing data. Declared in shared/schema.ts too, so `drizzle-kit push` keeps them.
CREATE INDEX IF NOT EXISTS "posts_media_url_idx" ON "posts" ("media_url") WHERE "media_url" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_avatar_url_idx" ON "users" ("avatar_url") WHERE "avatar_url" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_cover_url_idx" ON "users" ("cover_url") WHERE "cover_url" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_profile_picture_url_idx" ON "users" ("profile_picture_url") WHERE "profile_picture_url" IS NOT NULL;
