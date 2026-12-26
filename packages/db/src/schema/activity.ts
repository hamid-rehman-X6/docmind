import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  index,
  inet,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users, workspaces } from './accounts.ts';
export const activityCategory = pgEnum('activity_category', [
  'auth',
  'workspace',
  'member',
  'document',
  'ingestion',
  'chat',
  'retrieval',
  'usage',
  'security',
  'system',
]);
export const activitySeverity = pgEnum('activity_severity', [
  'debug',
  'info',
  'warning',
  'error',
  'critical',
]);
export const activityOutcome = pgEnum('activity_outcome', [
  'success',
  'failure',
  'skipped',
  'info',
]);
export const activityActor = pgEnum('activity_actor', ['user', 'system', 'worker', 'api']);
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

export const activityEvents = pgTable(
  'activity_events',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' })
      .notNull()
      .defaultNow(),
    category: activityCategory('category').notNull(),
    action: text('action').notNull(),
    severity: activitySeverity('severity').notNull(),
    outcome: activityOutcome('outcome').notNull(),
    actorType: activityActor('actor_type').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorLabel: text('actor_label').notNull(),
    targetType: text('target_type'),
    targetId: uuid('target_id'),
    targetLabel: text('target_label'),
    summary: text('summary').notNull(),
    explanation: text('explanation'),
    hint: text('hint'),
    details: jsonb('details').$type<Record<string, string | number>>().notNull().default({}),
    errorCode: text('error_code'),
    requestId: text('request_id'),
    correlationId: text('correlation_id'),
    jobId: text('job_id'),
    durationMs: integer('duration_ms'),
    ipAddress: inet('ip_address'),
    userAgent: text('user_agent'),
    dedupeKey: text('dedupe_key'),
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`to_tsvector('english', summary || ' ' || coalesce(target_label, ''))`,
    ),
  },
  (t) => [
    check(
      'activity_summary_plain',
      sql`char_length(${t.summary}) between 1 and 240 and ${t.summary} !~ '[<>[:cntrl:]]'`,
    ),
    check(
      'activity_details_bounded',
      sql`octet_length(${t.details}::text) <= 4096 and jsonb_typeof(${t.details}) = 'object'`,
    ),
    check(
      'activity_network_private',
      sql`${t.category} in ('auth','security') or (${t.ipAddress} is null and ${t.userAgent} is null)`,
    ),
    uniqueIndex('activity_dedupe_idx')
      .on(t.workspaceId, t.dedupeKey)
      .where(sql`${t.dedupeKey} is not null`),
    index('activity_feed_idx').on(t.workspaceId, t.occurredAt.desc(), t.id.desc()),
    index('activity_category_idx').on(t.workspaceId, t.category, t.occurredAt.desc()),
    index('activity_problems_idx')
      .on(t.workspaceId, t.occurredAt.desc())
      .where(sql`${t.severity} in ('warning','error','critical')`),
    index('activity_target_idx').on(t.workspaceId, t.targetType, t.targetId, t.occurredAt.desc()),
    index('activity_correlation_idx').on(t.workspaceId, t.correlationId),
    index('activity_search_idx').using('gin', t.searchVector),
  ],
);
export type NewActivity = Omit<typeof activityEvents.$inferInsert, 'id' | 'workspaceId'>;
