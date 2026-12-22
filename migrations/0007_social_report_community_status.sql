-- SEC-015: a community moderator's decision on a report is stored apart from the platform status that staff
-- works on (reports.status). Additive and idempotent.
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "community_status" text;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "community_handled_by" integer;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "community_handled_at" timestamp;
