ALTER TABLE "documents" ADD COLUMN "embedding_model" text;--> statement-breakpoint
UPDATE "documents" AS document
SET "embedding_model" = history.model
FROM (
  SELECT "workspace_id", min("model") AS model
  FROM "usage_logs"
  WHERE "operation" = 'embed' AND "detail" IS NULL
  GROUP BY "workspace_id"
  HAVING count(DISTINCT "model") = 1
) AS history
WHERE document."workspace_id" = history."workspace_id" AND document."status" = 'indexed';
