import { randomBytes } from 'node:crypto';
import { and, asc, count, desc, eq, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../client.ts';
import { activityEvents as events, workspaces, type NewActivity } from '../schema/index.ts';
import type { Transaction } from './common.ts';

type Executor = Database | Transaction;
type Row = typeof events.$inferSelect;
type Cursor = { at: string; id: string };
export type ActivityViewer = {
  userId: string;
  administrative: boolean;
  ownActions: string[];
  workspaceActions: string[];
};
export type ActivityFilter = {
  category?: Row['category'][];
  severity?: Row['severity'][];
  minSeverity?: Row['severity'];
  outcome?: Row['outcome'];
  actorUserId?: string;
  targetType?: string;
  targetId?: string;
  correlationId?: string;
  q?: string;
  from?: string;
  to?: string;
  action?: string;
};
export type ActivityPageOptions = ActivityFilter & {
  limit: number;
  cursor?: Cursor;
  after?: Cursor;
};
const feed = {
  id: events.id,
  occurredAt: events.occurredAt,
  action: events.action,
  category: events.category,
  severity: events.severity,
  outcome: events.outcome,
  actorType: events.actorType,
  actorUserId: events.actorUserId,
  actorLabel: events.actorLabel,
  targetType: events.targetType,
  targetId: events.targetId,
  targetLabel: events.targetLabel,
  summary: events.summary,
  explanation: events.explanation,
  hint: events.hint,
};
const technical = {
  details: events.details,
  errorCode: events.errorCode,
  requestId: events.requestId,
  correlationId: events.correlationId,
  jobId: events.jobId,
  durationMs: events.durationMs,
  ipAddress: events.ipAddress,
  userAgent: events.userAgent,
};

let idTime = 0,
  idSequence = 0;
export function activityUuid(timestamp = Date.now()) {
  if (timestamp > idTime) {
    idTime = timestamp;
    idSequence = 0;
  } else if (++idSequence >= 4096) {
    idTime++;
    idSequence = 0;
  }
  const bytes = randomBytes(16);
  bytes.writeUIntBE(idTime, 0, 6);
  bytes.writeUInt16BE(0x7000 | idSequence, 6);
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

export async function insertActivityEvent(db: Executor, workspaceId: string, event: NewActivity) {
  const [row] = await db
    .insert(events)
    .values({ ...event, workspaceId, id: activityUuid() })
    .onConflictDoNothing()
    .returning({ id: events.id });
  return row;
}
export function insertActivityBatch(db: Database, workspaceId: string, batch: NewActivity[]) {
  return db
    .insert(events)
    .values(batch.map((event) => ({ ...event, workspaceId, id: activityUuid() })))
    .onConflictDoNothing()
    .returning({ id: events.id });
}

function access(workspaceId: string, viewer: ActivityViewer) {
  return and(
    eq(events.workspaceId, workspaceId),
    viewer.administrative
      ? undefined
      : or(
          inArray(events.action, viewer.workspaceActions),
          and(eq(events.actorUserId, viewer.userId), inArray(events.action, viewer.ownActions)),
        ),
  );
}

function conditions(workspaceId: string, viewer: ActivityViewer, f: ActivityFilter) {
  return and(
    access(workspaceId, viewer),
    f.category ? inArray(events.category, f.category) : undefined,
    f.severity ? inArray(events.severity, f.severity) : undefined,
    f.minSeverity ? gte(events.severity, f.minSeverity) : undefined,
    f.outcome ? eq(events.outcome, f.outcome) : undefined,
    f.actorUserId ? eq(events.actorUserId, f.actorUserId) : undefined,
    f.targetType ? eq(events.targetType, f.targetType) : undefined,
    f.targetId ? eq(events.targetId, f.targetId) : undefined,
    f.correlationId
      ? viewer.administrative
        ? eq(events.correlationId, f.correlationId)
        : sql`false`
      : undefined,
    f.q ? sql`${events.searchVector} @@ websearch_to_tsquery('english', ${f.q})` : undefined,
    f.from ? gte(events.occurredAt, f.from) : undefined,
    f.to ? lt(events.occurredAt, f.to) : undefined,
    f.action ? eq(events.action, f.action) : undefined,
  );
}

function eventQuery(db: Database, viewer: ActivityViewer, where: SQL | undefined) {
  return db
    .select(viewer.administrative ? { ...feed, ...technical } : feed)
    .from(events)
    .where(where);
}
export function listActivityEvents(
  db: Database,
  workspaceId: string,
  viewer: ActivityViewer,
  options: ActivityPageOptions,
) {
  const cursor = options.after ?? options.cursor;
  const position =
    cursor &&
    (options.after
      ? sql`(${events.occurredAt}, ${events.id}) > (${cursor.at}::timestamptz,${cursor.id}::uuid)`
      : sql`(${events.occurredAt}, ${events.id}) < (${cursor.at}::timestamptz,${cursor.id}::uuid)`);
  const order = options.after ? asc : desc;
  return eventQuery(db, viewer, and(conditions(workspaceId, viewer, options), position))
    .orderBy(order(events.occurredAt), order(events.id))
    .limit(options.limit);
}
export async function getActivityEvent(
  db: Database,
  workspaceId: string,
  viewer: ActivityViewer,
  id: string,
) {
  const [event] = await eventQuery(
    db,
    viewer,
    and(access(workspaceId, viewer), eq(events.id, id)),
  ).limit(1);
  return event;
}
export function listRelatedEvents(
  db: Database,
  workspaceId: string,
  viewer: ActivityViewer,
  event: {
    id: string;
    targetId: string | null;
    targetType: string | null;
    correlationId?: string | null;
  },
) {
  const related = or(
    event.targetId && event.targetType
      ? and(eq(events.targetType, event.targetType), eq(events.targetId, event.targetId))
      : undefined,
    event.correlationId ? eq(events.correlationId, event.correlationId) : undefined,
  );
  if (!related) return Promise.resolve([]);
  return eventQuery(
    db,
    viewer,
    and(access(workspaceId, viewer), related, sql`${events.id} <> ${event.id}`),
  )
    .orderBy(asc(events.occurredAt), asc(events.id))
    .limit(50);
}
export async function getActivitySummary(
  db: Database,
  workspaceId: string,
  viewer: ActivityViewer,
  from: string,
  to: string,
) {
  const scope = conditions(workspaceId, viewer, { from, to });
  const [groups, last] = await Promise.all([
    db
      .select({
        category: events.category,
        severity: events.severity,
        action: events.action,
        outcome: events.outcome,
        total: count(),
      })
      .from(events)
      .where(scope)
      .groupBy(events.category, events.severity, events.action, events.outcome),
    eventQuery(db, viewer, and(scope, gte(events.severity, 'error')))
      .orderBy(desc(events.occurredAt), desc(events.id))
      .limit(1),
  ]);
  const severities: Record<string, number> = {},
    categories: Record<string, number> = {},
    failures: Record<string, number> = {};
  let total = 0,
    indexed = 0,
    answered = 0,
    errorCount = 0;
  for (const row of groups) {
    total += row.total;
    severities[row.severity] = (severities[row.severity] ?? 0) + row.total;
    categories[row.category] = (categories[row.category] ?? 0) + row.total;
    if (row.action === 'ingestion.indexed') indexed += row.total;
    if (row.action === 'chat.message.answered') answered += row.total;
    if (row.severity === 'error' || row.severity === 'critical') errorCount += row.total;
    if (row.outcome === 'failure') failures[row.action] = (failures[row.action] ?? 0) + row.total;
  }
  return {
    total,
    severities,
    categories,
    indexed,
    answered,
    errors: errorCount,
    warnings: severities.warning ?? 0,
    errorRate: total ? errorCount / total : 0,
    topFailures: Object.entries(failures)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([action, total]) => ({ action, count: total })),
    lastError: last[0] ?? null,
  };
}
export async function listRetentionWorkspaceIds(db: Database, after?: string) {
  return db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(after ? sql`${workspaces.id} > ${after}` : undefined)
    .orderBy(asc(workspaces.id))
    .limit(100);
}
export async function pruneActivity(db: Database, workspaceId: string, days: number) {
  const [row] = await db.execute<{ removed: number }>(
    sql`select cleanup_activity_events(${workspaceId}::uuid,${days}::int,500) as removed`,
  );
  return row?.removed ?? 0;
}
