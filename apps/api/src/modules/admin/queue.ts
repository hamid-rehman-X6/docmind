import { getQueueStats, listQueueDocuments, type Database } from '@docmind/db';
import { safeIngestionFailure } from '@docmind/rag';
import { id, statuses } from '@docmind/shared/ui';
import { bulkRetryRequest, queuePageQuery } from '@docmind/shared/ui-requests';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../../config.ts';
import { AppError } from '../../errors.ts';
import { userIdOf, workspaceOf, type AuthMiddleware } from '../../security/middleware.ts';
import type { ZodProvider } from '../../validation.ts';
import type { IngestionQueue } from '../documents/queue.ts';
import { createDocumentService } from '../documents/service.ts';
import type { Storage } from '../storage/s3.ts';

import { requestActivity } from '../activity/service.ts';

const params = z.object({ workspaceId: id });

export function registerQueueAdmin(
  app: FastifyInstance,
  db: Database,
  storage: Storage,
  queue: IngestionQueue,
  config: ApiConfig,
  auth: AuthMiddleware,
) {
  const routes = app.withTypeProvider<ZodProvider>();
  const service = createDocumentService(db, storage, queue, config);
  routes.addHook('preHandler', auth.authenticate);
  routes.addHook('preHandler', auth.requireWorkspaceRole('admin'));
  routes.addHook('onRequest', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
  });

  routes.get('/stats', { schema: { params } }, async (request) => {
    const now = Date.now();
    const { counts, stats } = await getQueueStats(
      db,
      workspaceOf(request).id,
      new Date(now - 7 * 86_400_000),
    );
    const byStatus = new Map(counts.map((row) => [row.status, row.count]));
    const sampleSize = (stats?.failed ?? 0) + (stats?.indexed ?? 0);
    return {
      counts: Object.fromEntries(statuses.map((status) => [status, byStatus.get(status) ?? 0])),
      averageMs: stats?.averageMs ?? null,
      p95Ms: stats?.p95Ms ?? null,
      sampleSize,
      failureRate: sampleSize ? (stats?.failed ?? 0) / sampleSize : null,
      oldestQueuedMs: stats?.oldest ? Math.max(0, now - new Date(stats.oldest).getTime()) : null,
    };
  });

  async function pageOf(workspaceId: string, page: number, limit: number, onlyFailed: boolean) {
    const rows = await listQueueDocuments(db, workspaceId, page, limit, onlyFailed);
    const items = await Promise.all(
      rows.slice(0, limit).map(async (row) => {
        const failure = row.status === 'failed' ? safeIngestionFailure(row.errorMessage) : null;
        const job = failure
          ? await queue.inspectFailure(workspaceId, row.id).catch(() => null)
          : null;
        return {
          id: row.id,
          filename: row.filename,
          status: row.status,
          attempts: row.attempts,
          errorMessage: failure?.message ?? null,
          failureCategory: job ? safeIngestionFailure(job).category : null,
          failedAt: failure ? row.updatedAt.toISOString() : null,
          queuedAt: row.queuedAt?.toISOString() ?? null,
          processingStartedAt: row.processingStartedAt?.toISOString() ?? null,
          indexedAt: row.indexedAt?.toISOString() ?? null,
        };
      }),
    );
    return { items, page, hasMore: rows.length > limit };
  }
  routes.get('/failed', { schema: { params, querystring: queuePageQuery } }, (request) =>
    pageOf(workspaceOf(request).id, request.query.page, request.query.limit, true),
  );
  routes.get('/recent', { schema: { params, querystring: queuePageQuery } }, (request) =>
    pageOf(workspaceOf(request).id, request.query.page, request.query.limit, false),
  );
  routes.post('/retry-all', { schema: { params, body: bulkRetryRequest } }, async (request) => {
    const workspaceId = workspaceOf(request).id;
    const result = { retried: 0, skipped: 0, unavailable: 0 };
    for (const { id, attempts } of request.body.documents) {
      try {
        const document = await service.retry(workspaceId, id, attempts);
        if (document) result.retried++;
        else result.skipped++;
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== 'QUEUE_UNAVAILABLE') throw error;
        result.unavailable++;
      }
    }
    request.log.info(
      { operation: 'queue_bulk_retry', workspaceId, userId: userIdOf(request), ...result },
      'Ingestion retry audited',
    );
    requestActivity(request, 'document.bulk_retry', { targetType: 'workspace' }, result);
    return result;
  });
}
