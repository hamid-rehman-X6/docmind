import { z } from 'zod';
import { categories, severities, outcomes, targetTypes, actorTypes } from './catalog.ts';
export { categories, severities, outcomes } from './catalog.ts';

export const activityCursor = z.string().regex(/^[A-Za-z0-9_-]{16,240}$/);
const date = z.iso.datetime({ offset: true });
const repeated = <T extends string>(choices: readonly T[]) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.split(',') : v),
    z.array(z.enum(choices)).min(1).max(10).optional(),
  );
export const activityFilters = z.object({
  category: repeated(categories),
  severity: repeated(severities),
  minSeverity: z.enum(severities).optional(),
  outcome: z.enum(outcomes).optional(),
  actorUserId: z.uuid().optional(),
  targetType: z.enum(targetTypes).optional(),
  targetId: z.uuid().optional(),
  correlationId: z
    .string()
    .regex(/^[a-z0-9._:-]{1,96}$/i)
    .optional(),
  q: z.string().trim().max(150).optional(),
  from: date.optional(),
  to: date.optional(),
  action: z
    .string()
    .regex(/^[a-z0-9._-]{1,80}$/)
    .optional(),
});
export const activityQuery = activityFilters
  .extend({
    limit: z.coerce.number().int().min(1).max(100).default(40),
    cursor: activityCursor.optional(),
    after: activityCursor.optional(),
  })
  .refine((value) => !value.cursor || !value.after);
export const activityRange = activityFilters.pick({ from: true, to: true });
export const activityItem = z.object({
  id: z.uuid(),
  occurredAt: z.string(),
  action: z.string(),
  category: z.enum(categories),
  severity: z.enum(severities),
  outcome: z.enum(outcomes),
  actorType: z.enum(actorTypes),
  actorUserId: z.uuid().nullable(),
  actorLabel: z.string(),
  targetType: z.enum(targetTypes).nullable(),
  targetId: z.uuid().nullable(),
  targetLabel: z.string().nullable(),
  summary: z.string(),
  explanation: z.string().nullable(),
  hint: z.string().nullable(),
  details: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  errorCode: z.string().nullable().optional(),
  requestId: z.string().nullable().optional(),
  correlationId: z.string().nullable().optional(),
  jobId: z.string().nullable().optional(),
  durationMs: z.number().nullable().optional(),
  ipAddress: z.string().nullable().optional(),
  userAgent: z.string().nullable().optional(),
});
export type ActivityItem = z.output<typeof activityItem>;
export const activityPage = z.object({
  items: z.array(activityItem),
  nextCursor: activityCursor.nullable(),
  latestCursor: activityCursor.nullable(),
});
export const activityDetail = z.object({ event: activityItem, related: z.array(activityItem) });
export const activitySummary = z.object({
  total: z.number(),
  severities: z.record(z.string(), z.number()),
  categories: z.record(z.string(), z.number()),
  errors: z.number(),
  warnings: z.number(),
  indexed: z.number(),
  answered: z.number(),
  errorRate: z.number(),
  topFailures: z.array(z.object({ action: z.string(), count: z.number() })),
  lastError: activityItem.nullable(),
});
export const systemStatus = z.object({
  dependencies: z.array(
    z.object({
      name: z.enum(['API', 'Database', 'Redis', 'Storage', 'Worker']),
      online: z.boolean(),
      latencyMs: z.number(),
      checkedAt: z.string(),
      lastSeenAt: z.string().nullable(),
    }),
  ),
  queueBacklog: z.number().nullable(),
  recentFailures: z.array(activityItem),
});
