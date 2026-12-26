import { getDocument, type Database } from '@docmind/db';
import type { FastifyInstance } from 'fastify';
import type { ApiConfig } from '../../config.ts';
import { userIdOf, workspaceOf, type AuthMiddleware } from '../../security/middleware.ts';
import type { ZodProvider } from '../../validation.ts';
import type { Storage } from '../storage/s3.ts';
import type { IngestionQueue } from './queue.ts';
import { AppError } from '../../errors.ts';
import { auditRequest, requestActivity } from '../activity/service.ts';
import { documentPagination, documentParams, uploadRequest, workspaceParams } from './schemas.ts';
import { createDocumentService } from './service.ts';

export async function registerDocumentRoutes(
  app: FastifyInstance,
  db: Database,
  storage: Storage,
  queue: IngestionQueue,
  config: ApiConfig,
  middleware: AuthMiddleware,
) {
  const routes = app.withTypeProvider<ZodProvider>();
  const service = createDocumentService(db, storage, queue, config);
  const member = middleware.requireWorkspaceRole('member');
  const admin = middleware.requireWorkspaceRole('admin');
  routes.addHook('preHandler', middleware.authenticate);
  routes.addHook('onRequest', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
  });

  routes.post(
    '/upload-url',
    { schema: { params: workspaceParams, body: uploadRequest }, preHandler: member },
    async (request, reply) => {
      const workspace = workspaceOf(request).id;
      try {
        const reservation = await service.requestUpload(
          workspace,
          userIdOf(request),
          request.body,
          (id, filename) => {
            requestActivity(
              request,
              'document.upload.requested',
              { targetType: 'document', targetId: id, targetLabel: filename, correlationId: id },
              { bytes: request.body.sizeBytes },
            );
          },
        );
        return reply.code(201).send(reservation);
      } catch (error) {
        if (error instanceof AppError && error.code === 'DUPLICATE_DOCUMENT') {
          const id = error.details?.documentId;
          requestActivity(
            request,
            'document.upload.duplicate_rejected',
            {
              targetType: 'document',
              targetId: id,
              targetLabel: request.body.filename,
              correlationId: id,
            },
            {},
          );
        }
        if (
          error instanceof AppError &&
          ['DOCUMENT_LIMIT', 'STORAGE_QUOTA_EXCEEDED'].includes(error.code)
        )
          requestActivity(
            request,
            'document.upload.blocked_quota',
            { targetType: 'document', targetLabel: request.body.filename },
            {},
          );
        throw error;
      }
    },
  );
  routes.post(
    '/:documentId/complete',
    { schema: { params: documentParams }, preHandler: member },
    async (request) => {
      const workspace = workspaceOf(request).id,
        id = request.params.documentId;
      try {
        return await service.complete(workspace, id, request.id, (doc) => {
          const context = {
            targetType: 'document' as const,
            targetId: id,
            targetLabel: doc.filename,
            correlationId: id,
          };
          requestActivity(
            request,
            'document.upload.completed',
            { ...context, dedupeKey: id + ':upload' },
            { bytes: doc.sizeBytes },
          );
          requestActivity(
            request,
            'ingestion.queued',
            { ...context, dedupeKey: id + ':queued', jobId: id },
            {},
          );
        });
      } catch (error) {
        if (error instanceof AppError && error.statusCode === 400)
          requestActivity(
            request,
            'document.upload.verification_failed',
            { targetType: 'document', targetId: id, correlationId: id },
            {},
          );
        throw error;
      }
    },
  );
  routes.get(
    '/',
    { schema: { params: workspaceParams, querystring: documentPagination }, preHandler: member },
    (request) => service.list(workspaceOf(request).id, request.query),
  );
  routes.get(
    '/:documentId',
    { schema: { params: documentParams }, preHandler: member },
    (request) => service.details(workspaceOf(request).id, request.params.documentId),
  );
  routes.get(
    '/:documentId/download-url',
    { schema: { params: documentParams }, preHandler: member },
    async (request) => {
      const workspace = workspaceOf(request).id,
        id = request.params.documentId;
      const result = await service.download(workspace, id);
      const doc = await getDocument(db, workspace, id).catch(() => undefined);
      requestActivity(
        request,
        'document.download_link.created',
        { targetType: 'document', targetId: id, targetLabel: doc?.filename, correlationId: id },
        {},
      );
      return result;
    },
  );
  routes.post(
    '/:documentId/retry',
    { schema: { params: documentParams }, preHandler: admin },
    async (request) => {
      const id = request.params.documentId;
      const result = await service.retry(workspaceOf(request).id, id);
      const context = {
        targetType: 'document' as const,
        targetId: id,
        targetLabel: result.filename,
        correlationId: id,
        jobId: id,
      };
      requestActivity(request, 'document.retry.requested', context, {});
      requestActivity(
        request,
        'ingestion.queued',
        { ...context, dedupeKey: id + ':queued:' + result.attempts },
        {},
      );
      return result;
    },
  );
  routes.delete(
    '/:documentId',
    { schema: { params: documentParams }, preHandler: admin },
    async (request, reply) => {
      const id = request.params.documentId;
      await service.remove(
        workspaceOf(request).id,
        id,
        auditRequest(
          request,
          'document.deleted',
          { targetType: 'document', targetId: id, correlationId: id },
          {},
        ),
      );
      return reply.code(204).send();
    },
  );
}
