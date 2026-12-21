import type { Database } from '@docmind/db';
import type { FastifyInstance } from 'fastify';
import type { ApiConfig } from '../../config.ts';
import { userIdOf, workspaceOf, type AuthMiddleware } from '../../security/middleware.ts';
import type { ZodProvider } from '../../validation.ts';
import type { Storage } from '../storage/s3.ts';
import type { IngestionQueue } from './queue.ts';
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
      const reservation = await service.requestUpload(
        workspaceOf(request).id,
        userIdOf(request),
        request.body,
      );
      return reply.code(201).send(reservation);
    },
  );
  routes.post(
    '/:documentId/complete',
    { schema: { params: documentParams }, preHandler: member },
    (request) => service.complete(workspaceOf(request).id, request.params.documentId),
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
    (request) => service.download(workspaceOf(request).id, request.params.documentId),
  );
  routes.post(
    '/:documentId/retry',
    { schema: { params: documentParams }, preHandler: admin },
    (request) => service.retry(workspaceOf(request).id, request.params.documentId),
  );
  routes.delete(
    '/:documentId',
    { schema: { params: documentParams }, preHandler: admin },
    async (request, reply) => {
      await service.remove(workspaceOf(request).id, request.params.documentId);
      return reply.code(204).send();
    },
  );
}
