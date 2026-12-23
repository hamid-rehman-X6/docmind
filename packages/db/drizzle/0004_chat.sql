CREATE TYPE "public"."message_status" AS ENUM('streaming', 'complete', 'stopped', 'error');--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "last_message_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "status" "message_status" DEFAULT 'complete' NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "latency_ms" integer;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "retrieval_debug" jsonb;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "document_ids" uuid[];--> statement-breakpoint
ALTER TABLE "usage_logs" ADD COLUMN "detail" text;--> statement-breakpoint
UPDATE "conversations" AS c SET "last_message_at" = COALESCE((
  SELECT max(m."created_at") FROM "messages" AS m
  WHERE m."workspace_id" = c."workspace_id" AND m."conversation_id" = c."id"
), c."created_at");--> statement-breakpoint
CREATE INDEX "conversations_workspace_activity_idx" ON "conversations" USING btree ("workspace_id","last_message_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "messages_workspace_status_idx" ON "messages" USING btree ("workspace_id","status");
