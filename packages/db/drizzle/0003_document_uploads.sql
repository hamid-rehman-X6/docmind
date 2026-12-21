-- PostgreSQL cannot use a newly added enum label as a default in the same transaction.
-- Replace the enum so the migration works both on fresh databases and existing installs.
ALTER TYPE "public"."document_status" RENAME TO "document_status_before_uploads";--> statement-breakpoint
CREATE TYPE "public"."document_status" AS ENUM ('pending_upload', 'queued', 'parsing', 'chunking', 'embedding', 'indexed', 'failed');--> statement-breakpoint
ALTER TABLE "documents" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "documents" ALTER COLUMN "status" TYPE "public"."document_status" USING "status"::text::"public"."document_status";--> statement-breakpoint
DROP TYPE "public"."document_status_before_uploads";--> statement-breakpoint
CREATE TABLE "upload_deletions" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"s3_key" text NOT NULL,
	"eligible_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ALTER COLUMN "status" SET DEFAULT 'pending_upload';--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "upload_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "ingestion_enqueued_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "upload_deletions_eligible_idx" ON "upload_deletions" USING btree ("eligible_at");
