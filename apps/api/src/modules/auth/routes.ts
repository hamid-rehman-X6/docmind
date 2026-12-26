import type { Database } from '@docmind/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiConfig } from '../../config.ts';
import { AppError, Unauthorized } from '../../errors.ts';
import type { AccessTokens } from '../../security/access.ts';
import { userIdOf, type AuthMiddleware } from '../../security/middleware.ts';
import type { ZodProvider } from '../../validation.ts';
import { loginSchema, registerSchema } from './schemas.ts';
import { createAuthService } from './service.ts';

import { requestContext } from '../activity/service.ts';

const refreshCookie = 'docmind_refresh';
const credentialLimit = {
  rateLimit: { max: 5, timeWindow: '1 minute', hook: 'preHandler' as const },
};

function metadata(request: FastifyRequest) {
  return { userAgent: request.headers['user-agent']?.slice(0, 1024) ?? null, ip: request.ip };
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  db: Database,
  config: ApiConfig,
  access: AccessTokens,
  middleware: AuthMiddleware,
) {
  const routes = app.withTypeProvider<ZodProvider>();
  const maxAge = config.REFRESH_TTL_DAYS * 86_400;
  const auth = await createAuthService(db, access, maxAge);
  const cookie = {
    path: '/auth',
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'lax',
  } as const;

  function sendTokens(reply: FastifyReply, tokens: { accessToken: string; refreshToken: string }) {
    reply.setCookie(refreshCookie, tokens.refreshToken, { ...cookie, maxAge });
    return { accessToken: tokens.accessToken };
  }

  routes.addHook('onRequest', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
  });

  async function requireTrustedOrigin(request: FastifyRequest) {
    if (request.headers.origin && request.headers.origin !== config.CORS_ORIGIN)
      throw new AppError(
        403,
        'AUTH_ORIGIN_MISMATCH',
        'Sign-in is unavailable at this address. Check the configured web origin.',
      );
  }

  routes.post(
    '/register',
    { schema: { body: registerSchema }, config: credentialLimit },
    async (request, reply) => {
      const result = await auth.register(request.body);
      const ctx = {
        ...requestContext(request),
        actorType: 'user' as const,
        workspaceId: result.workspace.id,
        actorUserId: result.user.id,
        actorLabel: result.user.name,
      };
      request.activity.emit('auth.registered', { ...ctx, targetType: 'account', details: {} });
      request.activity.emit('workspace.created', {
        ...ctx,
        targetType: 'workspace',
        targetId: result.workspace.id,
        targetLabel: result.workspace.name,
        details: {},
      });
      return reply.code(201).send(result);
    },
  );

  routes.post(
    '/login',
    { schema: { body: loginSchema }, config: credentialLimit, preHandler: requireTrustedOrigin },
    async (request, reply) => {
      return sendTokens(
        reply,
        await auth.login(request.body, metadata(request), (id, success) =>
          request.activity.account(success ? 'auth.login.success' : 'auth.login.failed', id, {
            ...requestContext(request),
            actorType: 'user',
          }),
        ),
      );
    },
  );

  routes.get('/session', async (request, reply) => {
    try {
      await auth.verifySession(request.cookies[refreshCookie]);
    } catch (error) {
      if (error instanceof Unauthorized) reply.clearCookie(refreshCookie, cookie);
      throw error;
    }
    await requireTrustedOrigin(request);
    return reply.code(204).send();
  });

  routes.post('/refresh', { preHandler: requireTrustedOrigin }, async (request, reply) => {
    try {
      return sendTokens(
        reply,
        await auth.refresh(request.cookies[refreshCookie], metadata(request), (id) =>
          request.activity.account('auth.token.reuse_detected', id, {
            ...requestContext(request),
            actorType: 'user',
          }),
        ),
      );
    } catch (error) {
      if (error instanceof Unauthorized) reply.clearCookie(refreshCookie, cookie);
      throw error;
    }
  });

  routes.post('/logout', { preHandler: requireTrustedOrigin }, async (request, reply) => {
    const userId = await auth.logout(request.cookies[refreshCookie]);
    if (userId)
      request.activity.account('auth.logout', userId, {
        ...requestContext(request),
        actorType: 'user',
      });
    return reply.clearCookie(refreshCookie, cookie).code(204).send();
  });

  routes.get('/me', { preHandler: middleware.authenticate }, async (request) =>
    auth.me(userIdOf(request)),
  );
}
