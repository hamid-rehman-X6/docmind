import { getIngestionQuota, insertActivityBatch, type Database } from '@docmind/db';
import type { IngestionUpdate } from '@docmind/rag';
import {
  buildActivityEvent,
  classifyActivityError,
  createActivityBuffer,
  quotaMilestones,
  type ActivityAction,
  type ActivityContext,
  type ActivityDetails,
  type IngestionJob,
} from '@docmind/shared';
import type { Logger } from 'pino';

export function createWorkerActivity(db: Database, logger: Logger) {
  const buffer = createActivityBuffer<NonNullable<ReturnType<typeof buildActivityEvent>>>(
    async (id, rows) => (await insertActivityBatch(db, id, rows)).length,
    (count) =>
      logger.warn({ count, code: 'ACTIVITY_INSERT_FAILED' }, 'Worker activity could not be saved'),
  );
  const failures = new Set<string>();
  function emit<K extends ActivityAction>(
    action: K,
    ctx: ActivityContext,
    details: ActivityDetails<K>,
  ) {
    try {
      const event = buildActivityEvent(
        action,
        { ...ctx, details },
        {
          production: process.env.NODE_ENV === 'production',
          debug: process.env.ACTIVITY_LOG_DEBUG === 'true',
        },
      );
      if (event) buffer.emit(event);
    } catch {
      logger.warn({
        action,
        correlation_id: ctx.correlationId,
        request_id: ctx.requestId,
        code: 'ACTIVITY_EVENT_REJECTED',
      });
    }
  }
  function stage(job: IngestionJob, event: IngestionUpdate, tries: number, maxAttempts: number) {
    const id = job.documentId;
    const ctx: ActivityContext = {
      workspaceId: job.workspaceId,
      actorType: 'worker',
      targetType: 'document',
      targetId: id,
      targetLabel: event.filename,
      correlationId: id,
      jobId: id,
      requestId: job.requestId ?? id,
      durationMs: event.elapsedMs,
    };
    const send = <K extends ActivityAction>(
      action: K,
      details: ActivityDetails<K>,
      errorCode?: ActivityContext['errorCode'],
    ) =>
      emit(
        action,
        { ...ctx, errorCode, dedupeKey: id + ':' + event.attempt + ':' + action },
        details,
      );
    if (event.kind === 'indexed') {
      void getIngestionQuota(db, job.workspaceId, new Date())
        .then((quota) => {
          if (!quota) return;
          for (const entry of quotaMilestones(quota.used, quota.quota))
            emit(
              entry.action,
              {
                ...ctx,
                targetType: 'workspace',
                targetId: job.workspaceId,
                targetLabel: undefined,
                dedupeKey: entry.dedupeKey,
              },
              entry.details,
            );
        })
        .catch(() => logger.warn({ correlation_id: id, code: 'ACTIVITY_QUOTA_LOOKUP_FAILED' }));
    }
    switch (event.kind) {
      case 'started':
        send('ingestion.started', { attempt: tries + 1, maxAttempts });
        break;
      case 'discarded':
        send('ingestion.discarded', {});
        break;
      case 'parsed':
        send('ingestion.stage.parsing.completed', {
          pages: event.pages,
          characters: event.characters,
        });
        break;
      case 'chunked':
        send('ingestion.stage.chunking.completed', {
          chunks: event.chunks,
          tokens: event.tokens,
          elapsedMs: event.elapsedMs,
        });
        break;
      case 'embedded':
        send('ingestion.stage.embedding.completed', {
          batches: event.batches,
          tokens: event.tokens,
          costUsd: event.costUsd,
          elapsedMs: event.elapsedMs,
        });
        if (failures.delete(job.workspaceId + ':embedding'))
          send('system.dependency.recovered', { dependency: 'embedding' });
        break;
      case 'indexed':
        send('ingestion.indexed', {
          chunks: event.chunks,
          tokens: event.tokens,
          elapsedMs: event.elapsedMs,
        });
        break;
      case 'failure': {
        const code = classifyActivityError(event.code, event.status);
        if (code === 'HASH_MISMATCH') send('ingestion.hash.mismatch', {});
        if (code === 'QUOTA_EXCEEDED') {
          send('ingestion.quota.blocked', {});
          send('usage.quota.blocked', {});
        }
        const dependency =
          code === 'STORAGE_UNAVAILABLE'
            ? 's3'
            : code === 'EMBEDDING_PROVIDER_UNAVAILABLE' || code === 'EMBEDDING_RATE_LIMITED'
              ? 'embedding'
              : null;
        if (dependency) {
          if (failures.size > 2000) failures.clear();
          failures.add(job.workspaceId + ':' + dependency);
          send('system.dependency.failed', { dependency }, code);
        }
        if (event.retry)
          send(
            'ingestion.attempt.failed',
            { attempt: tries + 1, maxAttempts, retryInMs: 1000 * 2 ** tries },
            code,
          );
        else send('ingestion.failed.permanent', { stage: event.stage, attempt: tries + 1 }, code);
        break;
      }
    }
  }
  return {
    stage,
    shutdown: buffer.shutdown,
    metrics: buffer.metrics,
    stalled(job: IngestionJob, attempt: number) {
      emit(
        'system.job.stalled',
        {
          workspaceId: job.workspaceId,
          actorType: 'worker',
          targetType: 'document',
          targetId: job.documentId,
          correlationId: job.documentId,
          jobId: job.documentId,
          requestId: job.requestId ?? job.documentId,
          dedupeKey: job.documentId + ':' + attempt + ':stalled',
        },
        {},
      );
    },
  };
}
