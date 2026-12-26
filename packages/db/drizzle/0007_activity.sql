CREATE TYPE "public"."activity_actor" AS ENUM('user', 'system', 'worker', 'api');--> statement-breakpoint
CREATE TYPE "public"."activity_category" AS ENUM('auth', 'workspace', 'member', 'document', 'ingestion', 'chat', 'retrieval', 'usage', 'security', 'system');--> statement-breakpoint
CREATE TYPE "public"."activity_outcome" AS ENUM('success', 'failure', 'skipped', 'info');--> statement-breakpoint
CREATE TYPE "public"."activity_severity" AS ENUM('debug', 'info', 'warning', 'error', 'critical');--> statement-breakpoint
CREATE TABLE "activity_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"category" "activity_category" NOT NULL,
	"action" text NOT NULL,
	"severity" "activity_severity" NOT NULL,
	"outcome" "activity_outcome" NOT NULL,
	"actor_type" "activity_actor" NOT NULL,
	"actor_user_id" uuid,
	"actor_label" text NOT NULL,
	"target_type" text,
	"target_id" uuid,
	"target_label" text,
	"summary" text NOT NULL,
	"explanation" text,
	"hint" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_code" text,
	"request_id" text,
	"correlation_id" text,
	"job_id" text,
	"duration_ms" integer,
	"ip_address" "inet",
	"user_agent" text,
	"dedupe_key" text,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', summary || ' ' || coalesce(target_label, ''))) STORED,
	CONSTRAINT "activity_summary_plain" CHECK (char_length("activity_events"."summary") between 1 and 240 and "activity_events"."summary" !~ '[<>[:cntrl:]]'),
	CONSTRAINT "activity_details_bounded" CHECK (octet_length("activity_events"."details"::text) <= 4096 and jsonb_typeof("activity_events"."details") = 'object'),
	CONSTRAINT "activity_network_private" CHECK ("activity_events"."category" in ('auth','security') or ("activity_events"."ip_address" is null and "activity_events"."user_agent" is null))
);
--> statement-breakpoint
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "activity_dedupe_idx" ON "activity_events" USING btree ("workspace_id","dedupe_key") WHERE "activity_events"."dedupe_key" is not null;--> statement-breakpoint
CREATE INDEX "activity_feed_idx" ON "activity_events" USING btree ("workspace_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "activity_category_idx" ON "activity_events" USING btree ("workspace_id","category","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "activity_problems_idx" ON "activity_events" USING btree ("workspace_id","occurred_at" DESC NULLS LAST) WHERE "activity_events"."severity" in ('warning','error','critical');--> statement-breakpoint
CREATE INDEX "activity_target_idx" ON "activity_events" USING btree ("workspace_id","target_type","target_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "activity_correlation_idx" ON "activity_events" USING btree ("workspace_id","correlation_id");--> statement-breakpoint
CREATE INDEX "activity_search_idx" ON "activity_events" USING gin ("search_vector");--> statement-breakpoint
CREATE FUNCTION protect_activity_events() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM workspaces WHERE id = OLD.workspace_id) AND pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    IF current_setting('docmind.activity_retention', true) = 'on'
      AND OLD.occurred_at < statement_timestamp() - make_interval(days =>
        CASE WHEN OLD.severity = 'critical' OR OLD.category = 'security' THEN 365
             ELSE greatest(1, coalesce(nullif(current_setting('docmind.activity_retention_days', true), '')::int, 90)) END)
    THEN
      RETURN OLD;
    END IF;
  ELSIF pg_trigger_depth() > 1 AND OLD.actor_user_id IS NOT NULL AND NEW.actor_user_id IS NULL
    AND (to_jsonb(NEW) - 'actor_user_id' - 'search_vector') = (to_jsonb(OLD) - 'actor_user_id' - 'search_vector')
    AND NOT EXISTS (SELECT 1 FROM users WHERE id = OLD.actor_user_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Activity events are append-only' USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER activity_events_append_only BEFORE UPDATE OR DELETE ON activity_events
FOR EACH ROW EXECUTE FUNCTION protect_activity_events();
--> statement-breakpoint
CREATE FUNCTION cleanup_activity_events(scope uuid, ordinary_days int DEFAULT 90, batch_size int DEFAULT 500)
RETURNS int LANGUAGE plpgsql AS $$
DECLARE removed int;
BEGIN
  PERFORM set_config('docmind.activity_retention', 'on', true);
  PERFORM set_config('docmind.activity_retention_days', greatest(1, ordinary_days)::text, true);
  DELETE FROM activity_events e WHERE e.workspace_id = scope AND e.id IN (
    SELECT id FROM activity_events WHERE workspace_id = scope
    AND occurred_at < statement_timestamp() - make_interval(days =>
      CASE WHEN severity = 'critical' OR category = 'security' THEN 365 ELSE greatest(1, ordinary_days) END)
    ORDER BY occurred_at, id LIMIT least(1000, greatest(1, batch_size)) FOR UPDATE SKIP LOCKED
  );
  GET DIAGNOSTICS removed = ROW_COUNT;
  PERFORM set_config('docmind.activity_retention', 'off', true);
  RETURN removed;
END;
$$;
