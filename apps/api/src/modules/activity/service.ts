import { createHash } from 'node:crypto';
import {
  getPublicUser,
  insertActivityBatch,
  insertActivityEvent,
  listUserWorkspaces,
  type Database,
  type ActivityViewer,
} from '@docmind/db';
import {
  activityCatalog,
  buildActivityEvent,
  createActivityBuffer,
  type ActivityAction,
  type ActivityContext,
  type ActivityDetails,
} from '@docmind/shared';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';

type Context = Omit<ActivityContext, 'workspaceId'>;
type Entry = NonNullable<ReturnType<typeof buildActivityEvent>>;
type Executor = Parameters<typeof insertActivityEvent>[0];
type AggregateAction = 'auth.rate_limited' | 'security.role.denied';
const policies = Object.entries(activityCatalog);
export function activityViewer(request: FastifyRequest): ActivityViewer {
  return {
    userId: request.user!.id,
    administrative: request.workspace!.role !== 'member',
    ownActions: policies
      .filter(([, value]) => value.visibility === 'own')
      .map(([action]) => action),
    workspaceActions: policies
      .filter(([, value]) => value.visibility === 'workspace')
      .map(([action]) => action),
  };
}

export function createActivityService(
  db: Database,
  logger: FastifyBaseLogger,
  env: NodeJS.ProcessEnv,
) {
  const settings = {
    production: env.NODE_ENV === 'production',
    debug: env.ACTIVITY_LOG_DEBUG === 'true',
  };
  const buffer = createActivityBuffer<Entry & { withActor: (name: string) => Entry }>(
    async (workspaceId, entries) => {
      const actors = new Map<string, string>();
      for (const id of new Set(
        entries.flatMap((entry) =>
          entry.actorUserId && entry.actorLabel === 'A workspace member' ? [entry.actorUserId] : [],
        ),
      )) {
        const actor = await getPublicUser(db, id);
        if (actor) actors.set(id, actor.name);
      }
      return (
        await insertActivityBatch(
          db,
          workspaceId,
          entries.map(({ withActor, ...row }) => {
            const name = row.actorUserId && actors.get(row.actorUserId);
            return name ? withActor(name) : row;
          }),
        )
      ).length;
    },
    (count) =>
      logger.warn({ count, code: 'ACTIVITY_INSERT_FAILED' }, 'Activity events could not be saved'),
  );
  let invalid = 0;
  function emit<K extends ActivityAction>(
    action: K,
    payload: ActivityContext & { details: ActivityDetails<K> },
  ) {
    try {
      const event = buildActivityEvent(action, payload, settings);
      if (event)
        buffer.emit({
          ...event,
          withActor: (actorLabel) =>
            buildActivityEvent(
              action,
              { ...payload, actorLabel, occurredAt: event.occurredAt },
              settings,
            ) ?? event,
        });
    } catch {
      invalid++;
      logger.warn(
        {
          action,
          request_id: payload.requestId,
          correlation_id: payload.correlationId,
          code: 'ACTIVITY_EVENT_REJECTED',
        },
        'Activity event could not be prepared',
      );
    }
  }
  async function audit<K extends ActivityAction>(
    tx: Executor,
    action: K,
    payload: ActivityContext & { details: ActivityDetails<K> },
  ) {
    const event = buildActivityEvent(action, payload, settings);
    if (event) await insertActivityEvent(tx, payload.workspaceId, event);
  }
  const buckets = new Map<
    string,
    {
      count: number;
      action: AggregateAction;
      payload: ActivityContext;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  function flushBucket(key: string) {
    const bucket = buckets.get(key);
    if (!bucket) return;
    clearTimeout(bucket.timer);
    buckets.delete(key);
    emit(bucket.action, { ...bucket.payload, dedupeKey: key, details: { count: bucket.count } });
  }
  function aggregate(action: AggregateAction, payload: ActivityContext) {
    const window = 300000;
    const time = Date.now();
    const key = createHash('sha256')
      .update(
        [
          action,
          payload.workspaceId,
          payload.actorUserId ?? payload.ipAddress,
          Math.floor(time / window),
        ].join(':'),
      )
      .digest('hex');
    const existing = buckets.get(key);
    if (existing) {
      existing.count++;
      return;
    }
    if (buckets.size >= 500) {
      invalid++;
      return;
    }
    const timer = setTimeout(() => flushBucket(key), window - (time % window));
    timer.unref();
    buckets.set(key, { count: 1, action, payload, timer });
  }
  const authTasks = new Set<Promise<void>>();
  function account(
    action:
      | 'auth.login.success'
      | 'auth.login.failed'
      | 'auth.logout'
      | 'auth.token.reuse_detected'
      | 'auth.rate_limited',
    userId: string,
    ctx: Context,
  ) {
    if (authTasks.size >= 128) {
      invalid++;
      return;
    }
    const task = (async () => {
      const [user, workspaces] = await Promise.all([
        getPublicUser(db, userId),
        listUserWorkspaces(db, userId),
      ]);
      if (!user) return;
      for (const workspace of workspaces) {
        const payload = {
          ...ctx,
          workspaceId: workspace.id,
          actorUserId: userId,
          actorLabel: action === 'auth.login.failed' ? user.email : user.name,
          targetType: 'account' as const,
        };
        if (action === 'auth.rate_limited') aggregate(action, payload);
        else emit(action, { ...payload, details: {} });
      }
    })()
      .catch(() => {
        invalid++;
        logger.warn({ code: 'ACTIVITY_ACCOUNT_FAILED' }, 'Account activity could not be saved');
      })
      .finally(() => authTasks.delete(task));
    authTasks.add(task);
  }
  return {
    emit,
    audit,
    aggregate,
    account,
    metrics: () => {
      const m = buffer.metrics();
      return { ...m, dropped: m.dropped + invalid };
    },
    async shutdown() {
      await Promise.allSettled(authTasks);
      for (const key of buckets.keys()) flushBucket(key);
      await buffer.shutdown();
    },
  };
}

export type ActivityService = ReturnType<typeof createActivityService>;
declare module 'fastify' {
  interface FastifyRequest {
    activity: ActivityService;
  }
}

export function requestActivity<K extends ActivityAction>(
  request: FastifyRequest,
  action: K,
  ctx: Context,
  details: ActivityDetails<K>,
) {
  if (!request.workspace) return;
  request.activity.emit(action, {
    ...requestContext(request),
    workspaceId: request.workspace.id,
    ...ctx,
    details,
  });
}
export function requestContext(request: FastifyRequest): Context {
  return {
    actorType: request.user ? 'user' : 'api',
    actorUserId: request.user?.id,
    actorLabel: request.user?.name,
    requestId: request.id,
    ipAddress: request.ip,
    userAgent: request.headers['user-agent'],
  };
}

export function auditRequest<K extends ActivityAction>(
  request: FastifyRequest,
  action: K,
  ctx: Context,
  details: ActivityDetails<K>,
) {
  return async (tx: Executor, targetLabel: string) => {
    const context = requestContext(request);
    const actor = context.actorUserId ? await getPublicUser(tx, context.actorUserId) : undefined;
    await request.activity.audit(tx, action, {
      ...context,
      workspaceId: request.workspace!.id,
      ...ctx,
      actorLabel: actor ? actor.name : context.actorLabel,
      targetLabel,
      details,
    });
  };
}
