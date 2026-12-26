import { Readable } from 'node:stream';
import {
  checkDatabaseConnection,
  getActivityEvent,
  getActivitySummary,
  getQueueStats,
  listActivityEvents,
  listRelatedEvents,
  type Database,
} from '@docmind/db';
import { activityFilters, activityQuery, activityRange } from '@docmind/shared/activity-contract';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BadRequest, NotFound } from '../../errors.ts';
import { userIdOf, workspaceOf, type AuthMiddleware } from '../../security/middleware.ts';
import type { ZodProvider } from '../../validation.ts';
import type { IngestionQueue } from '../documents/queue.ts';
import type { Storage } from '../storage/s3.ts';
import { activityViewer, requestActivity } from './service.ts';

const ws = z.object({ workspaceId: z.uuid() });
const ref = z.object({
  id: z.uuid(),
  at: z
    .string()
    .regex(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d(?::?\d\d)?)$/)
    .refine((v) => Number.isFinite(Date.parse(v))),
});
const encode = (row: { id: string; occurredAt: string } | undefined) =>
  row
    ? Buffer.from(JSON.stringify({ id: row.id, at: row.occurredAt })).toString('base64url')
    : null;
function decode(value: string | undefined) {
  if (!value) return;
  try {
    return ref.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
  } catch {
    throw new BadRequest('Invalid activity cursor.');
  }
}
function range(query: { from?: string; to?: string }, maximum: number, defaultDays: number) {
  const to = query.to ? Date.parse(query.to) : Date.now() + 1;
  const from = query.from ? Date.parse(query.from) : to - defaultDays * 86400000;
  if (from >= to || to - from > maximum * 86400000)
    throw new BadRequest('Select a shorter activity date range.');
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}
function setting(value: unknown, fallback: number, max: number) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? Math.min(max, number) : fallback;
}
export function activityCsvCell(value: unknown) {
  let text = value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  if (/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
async function check(name: string, operation: () => Promise<string | null | void>) {
  const start = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const lastSeenAt = await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Check timed out')), 2000);
      }),
    ]);
    return {
      name,
      online:
        name !== 'Worker' || Boolean(lastSeenAt && Date.now() - Date.parse(lastSeenAt) < 30000),
      lastSeenAt: lastSeenAt ?? null,
      latencyMs: Date.now() - start,
      checkedAt: new Date().toISOString(),
    };
  } catch {
    return {
      name,
      online: false,
      lastSeenAt: null,
      latencyMs: Date.now() - start,
      checkedAt: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function registerActivityRoutes(
  app: FastifyInstance,
  db: Database,
  queue: IngestionQueue,
  storage: Storage,
  auth: AuthMiddleware,
  env: NodeJS.ProcessEnv,
) {
  const api = app.withTypeProvider<ZodProvider>();
  const admin = auth.requireWorkspaceRole('admin');
  const throttle = app.createRateLimit({
    max: 90,
    timeWindow: '1 minute',
    keyGenerator: (req) => 'activity:' + userIdOf(req),
  });
  api.addHook('preHandler', auth.authenticate);
  api.addHook('preHandler', auth.requireWorkspaceRole('member'));
  api.addHook('preHandler', async (req) => {
    const limited = await throttle(req);
    if ('isExceeded' in limited && limited.isExceeded)
      throw Object.assign(new Error('Rate limited'), { statusCode: 429 });
  });
  api.addHook('onRequest', async (_, reply) => {
    reply.header('cache-control', 'no-store');
  });
  api.get('/activity', { schema: { params: ws, querystring: activityQuery } }, async (req) => {
    const { cursor, after, limit, ...filters } = req.query;
    const rows = await listActivityEvents(db, workspaceOf(req).id, activityViewer(req), {
      ...filters,
      limit: limit + 1,
      cursor: decode(cursor),
      after: decode(after),
    });
    const items = rows.slice(0, limit);
    return {
      items,
      nextCursor: rows.length > limit ? encode(items.at(-1)) : null,
      latestCursor: encode(after ? items.at(-1) : items[0]),
    };
  });
  api.get(
    '/activity/summary',
    { schema: { params: ws, querystring: activityRange } },
    async (req) => {
      const { from, to } = range(req.query, 366, 1);
      return getActivitySummary(db, workspaceOf(req).id, activityViewer(req), from, to);
    },
  );
  api.get(
    '/activity/:eventId',
    { schema: { params: ws.extend({ eventId: z.uuid() }) } },
    async (req) => {
      const scope = workspaceOf(req).id;
      const viewer = activityViewer(req);
      const event = await getActivityEvent(db, scope, viewer, req.params.eventId);
      if (!event) throw new NotFound('Activity event not found.');
      return { event, related: await listRelatedEvents(db, scope, viewer, event) };
    },
  );
  api.get(
    '/activity/export',
    {
      preHandler: admin,
      schema: {
        params: ws,
        querystring: activityFilters.extend({ format: z.enum(['csv', 'json']) }),
      },
    },
    async (req, reply) => {
      const { format, ...filters } = req.query;
      const maxDays = setting(env.ACTIVITY_EXPORT_MAX_DAYS, 31, 366);
      const maxRows = setting(env.ACTIVITY_EXPORT_MAX_ROWS, 10000, 100000);
      const scope = workspaceOf(req).id,
        viewer = activityViewer(req);
      const time = range(filters, maxDays, Math.min(7, maxDays));
      const columns = [
        'occurredAt',
        'id',
        'category',
        'action',
        'severity',
        'outcome',
        'actorLabel',
        'targetLabel',
        'summary',
        'explanation',
        'hint',
        'details',
        'errorCode',
        'requestId',
        'correlationId',
        'jobId',
        'durationMs',
        'ipAddress',
        'userAgent',
      ] as const;
      requestActivity(req, 'security.export.created', { targetType: 'export' }, { format });
      async function* stream() {
        let remaining = maxRows,
          first = true;
        let cursor: { at: string; id: string } | undefined;
        yield format === 'json' ? '[' : columns.join(',') + '\r\n';
        while (remaining && !reply.raw.destroyed) {
          const limit = Math.min(100, remaining);
          const rows = await listActivityEvents(db, scope, viewer, {
            ...filters,
            ...time,
            limit,
            cursor,
          });
          for (const row of rows) {
            yield format === 'json'
              ? (first ? '' : ',') + JSON.stringify(row)
              : columns
                  .map((key) => activityCsvCell(key in row ? row[key as keyof typeof row] : null))
                  .join(',') + '\r\n';
            first = false;
          }
          if (rows.length < limit) break;
          const last = rows.at(-1)!;
          cursor = { at: last.occurredAt, id: last.id };
          remaining -= rows.length;
        }
        if (format === 'json') yield ']';
      }
      return reply
        .header('content-disposition', 'attachment; filename="docmind-activity.' + format + '"')
        .type(format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json')
        .send(Readable.from(stream()));
    },
  );
  const snapshots = new Map<string, boolean>();
  api.get('/admin/system-status', { preHandler: admin, schema: { params: ws } }, async (req) => {
    const scope = workspaceOf(req).id;
    const [dependencies, failureRows, backlog] = await Promise.all([
      Promise.all([
        check('API', async () => null),
        check('Database', () => checkDatabaseConnection(db)),
        check('Redis', () => queue.ping()),
        check('Storage', () => storage.checkBucket()),
        check('Worker', () => queue.workerHeartbeat()),
      ]),
      listActivityEvents(db, scope, activityViewer(req), {
        limit: 5,
        action: 'system.dependency.failed',
      }).catch(() => []),
      Promise.race([
        getQueueStats(db, scope, new Date(Date.now() - 604800000)).catch(() => null),
        new Promise<null>((resolve) => {
          const timer = setTimeout(() => resolve(null), 2000);
          timer.unref();
        }),
      ]),
    ]);
    for (const row of dependencies) {
      const name = ({ Database: 'database', Redis: 'redis', Storage: 's3' } as const)[
        row.name as 'Database' | 'Redis' | 'Storage'
      ];
      if (!name) continue;
      const key = scope + ':' + name;
      const previous = snapshots.get(key);
      if (snapshots.size >= 3000) snapshots.clear();
      snapshots.set(key, row.online);
      if (row.online && previous === false)
        requestActivity(
          req,
          'system.dependency.recovered',
          { actorType: 'api' },
          { dependency: name },
        );
      if (!row.online && previous !== false)
        requestActivity(
          req,
          'system.dependency.failed',
          {
            actorType: 'api',
            errorCode: (
              {
                database: 'DATABASE_UNAVAILABLE',
                redis: 'QUEUE_UNAVAILABLE',
                s3: 'STORAGE_UNAVAILABLE',
              } as const
            )[name],
          },
          { dependency: name },
        );
    }
    return {
      dependencies,
      queueBacklog: backlog
        ? (backlog.counts.find((row) => row.status === 'queued')?.count ?? 0)
        : null,
      recentFailures: failureRows,
    };
  });
}
