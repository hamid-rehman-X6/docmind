import { validRequestId } from '@docmind/shared';
import { createActivityService } from './modules/activity/service.ts';
import { registerActivityRoutes } from './modules/activity/routes.ts';
import { randomUUID } from 'node:crypto';
import type { Writable } from 'node:stream';
import { checkDatabaseConnection, createDatabase } from '@docmind/db';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { readConfig } from './config.ts';
import { AppError, registerErrorHandlers } from './errors.ts';
import { registerAuthRoutes } from './modules/auth/routes.ts';
import { createIngestionQueue } from './modules/documents/queue.ts';
import { registerChatRoutes } from './modules/chat/routes.ts';
import { registerQueueAdmin } from './modules/admin/queue.ts';
import type { setupChat } from './modules/chat/config.ts';
import { registerDocumentRoutes } from './modules/documents/routes.ts';
import { createStorage } from './modules/storage/s3.ts';
import { registerWorkspaceRoutes } from './modules/workspaces/routes.ts';
import { createAccessTokens } from './security/access.ts';
import { createAuthMiddleware } from './security/middleware.ts';
import { zodValidator } from './validation.ts';

type AppOptions = {
  env?: NodeJS.ProcessEnv;
  logStream?: Writable;
  chat?: ReturnType<typeof setupChat>;
  requestLimit?: number;
};

export function buildApp(options: AppOptions = {}) {
  const config = readConfig(options.env);
  const { db, close } = createDatabase(config.DATABASE_URL);
  const storage = createStorage(config);
  const queue = createIngestionQueue(config.REDIS_URL, config.QUEUE_PREFIX);
  const access = createAccessTokens(config);
  const middleware = createAuthMiddleware(db, access);

  const app = Fastify({
    requestIdHeader: false,
    logController: new Fastify.LogController({ requestIdLogLabel: 'request_id' }),
    genReqId: (request) => validRequestId(request.headers['x-request-id']) ?? randomUUID(),
    logger: {
      stream: options.logStream,
      serializers: { req: (request) => ({ method: request.method }) },
      redact: {
        remove: true,
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          'password',
          'passwordHash',
          'accessToken',
          'refreshToken',
          'token',
          '*.password',
          '*.passwordHash',
          '*.accessToken',
          '*.refreshToken',
          '*.token',
          '*.uploadUrl',
          '*.downloadUrl',
        ],
      },
    },
  });
  const activity = createActivityService(db, app.log, options.env ?? process.env);
  app.decorateRequest('activity', { getter: () => activity });
  app.decorateRequest('user', null);
  app.decorateRequest('workspace', null);
  app.addHook('onClose', async () => {
    await activity.shutdown();
    storage.close();
    await Promise.all([queue.close(), close()]);
  });
  if (config.NODE_ENV !== 'production') app.addHook('onReady', () => storage.ensureBucket());
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    request.log = request.log.child({ correlation_id: request.id });
  });
  app.setValidatorCompiler(zodValidator);
  registerErrorHandlers(app, db);
  app.register(cors, {
    origin: (origin, callback) => callback(null, origin === config.CORS_ORIGIN),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  });
  app.register(helmet);
  app.register(cookie);
  app.register(rateLimit, {
    max: options.requestLimit ?? 100,
    timeWindow: '1 minute',
    errorResponseBuilder: () => new AppError(429, 'RATE_LIMITED', 'Too many requests.'),
  });

  app.get('/', async () => ({ message: 'Hello from DocMind API' }));
  app.get('/health', async () => {
    try {
      await checkDatabaseConnection(db);
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable.');
    }
    return { status: 'ok', activity: activity.metrics() };
  });
  app.register((instance) => registerAuthRoutes(instance, db, config, access, middleware), {
    prefix: '/auth',
  });
  app.register((instance) => registerWorkspaceRoutes(instance, db, middleware), {
    prefix: '/workspaces',
  });
  app.register(
    (instance) => registerDocumentRoutes(instance, db, storage, queue, config, middleware),
    {
      prefix: '/workspaces/:workspaceId/documents',
    },
  );
  app.register((instance) => registerChatRoutes(instance, db, config, middleware, options.chat), {
    prefix: '/workspaces/:workspaceId',
  });
  app.register((instance) => registerQueueAdmin(instance, db, storage, queue, config, middleware), {
    prefix: '/workspaces/:workspaceId/admin/queue',
  });
  app.register(
    (instance) =>
      registerActivityRoutes(instance, db, queue, storage, middleware, options.env ?? process.env),
    { prefix: '/workspaces/:workspaceId' },
  );
  return app;
}
