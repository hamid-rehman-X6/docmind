import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../client.ts';
import { documents } from '../schema/index.ts';

export async function getQueueStats(db: Database, workspaceId: string, since: Date) {
  const scope = eq(documents.workspaceId, workspaceId);
  const duration = sql`greatest(0, extract(epoch from (${documents.indexedAt} - ${documents.processingStartedAt})) * 1000)`;
  const measured = sql`${documents.indexedAt} >= ${since.toISOString()}::timestamptz and ${documents.processingStartedAt} is not null`;
  const [counts, [stats]] = await Promise.all([
    db
      .select({ status: documents.status, count: count() })
      .from(documents)
      .where(scope)
      .groupBy(documents.status),
    db
      .select({
        averageMs: sql<number | null>`avg(${duration}) filter (where ${measured})`.mapWith(Number),
        p95Ms: sql<
          number | null
        >`percentile_cont(0.95) within group (order by ${duration}) filter (where ${measured})`.mapWith(
          Number,
        ),
        failed:
          sql<number>`count(*) filter (where ${documents.status} = 'failed' and ${documents.updatedAt} >= ${since.toISOString()}::timestamptz)`.mapWith(
            Number,
          ),
        indexed:
          sql<number>`count(*) filter (where ${documents.status} = 'indexed' and ${documents.indexedAt} >= ${since.toISOString()}::timestamptz)`.mapWith(
            Number,
          ),
        oldest: sql<
          string | null
        >`min(coalesce(${documents.ingestionEnqueuedAt}, ${documents.updatedAt})) filter (where ${documents.status} = 'queued')`,
      })
      .from(documents)
      .where(scope),
  ]);
  return { counts, stats };
}

export function listQueueDocuments(
  db: Database,
  workspaceId: string,
  page: number,
  limit: number,
  onlyFailed = false,
) {
  return db
    .select({
      id: documents.id,
      filename: documents.filename,
      status: documents.status,
      attempts: documents.attempts,
      errorMessage: documents.errorMessage,
      updatedAt: documents.updatedAt,
      queuedAt: documents.ingestionEnqueuedAt,
      processingStartedAt: documents.processingStartedAt,
      indexedAt: documents.indexedAt,
    })
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        onlyFailed ? eq(documents.status, 'failed') : undefined,
      ),
    )
    .orderBy(desc(documents.updatedAt), desc(documents.id))
    .limit(limit + 1)
    .offset((page - 1) * limit);
}
