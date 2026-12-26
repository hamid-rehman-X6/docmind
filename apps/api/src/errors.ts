import { getUserByEmail, type Database } from '@docmind/db';
import { classifyActivityError } from '@docmind/shared';
import { requestActivity, requestContext } from './modules/activity/service.ts';
import type { FastifyInstance } from 'fastify';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: { documentId?: string; resetsAt?: string };

  constructor(statusCode: number, code: string, message: string, details?: AppError['details']) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class BadRequest extends AppError {
  constructor(message = 'Invalid request.') {
    super(400, 'BAD_REQUEST', message);
  }
}
export class Unauthorized extends AppError {
  constructor(message = 'Authentication required.') {
    super(401, 'UNAUTHORIZED', message);
  }
}
export class Forbidden extends AppError {
  constructor(message = 'Insufficient permissions.') {
    super(403, 'FORBIDDEN', message);
  }
}
export class NotFound extends AppError {
  constructor(message = 'Resource not found.') {
    super(404, 'NOT_FOUND', message);
  }
}
export class Conflict extends AppError {
  constructor(message = 'The request conflicts with existing data.') {
    super(409, 'CONFLICT', message);
  }
}

export class LastOwnerConflict extends Conflict {}

function publicError(error: unknown) {
  if (error instanceof AppError) return error;
  if (typeof error === 'object' && error !== null && 'statusCode' in error) {
    switch (error.statusCode) {
      case 400:
        return new BadRequest();
      case 401:
        return new Unauthorized();
      case 403:
        return new Forbidden();
      case 404:
        return new NotFound();
      case 413:
        return new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
      case 415:
        return new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported content type.');
      case 429:
        return new AppError(429, 'RATE_LIMITED', 'Too many requests.');
    }
  }
  return new AppError(500, 'INTERNAL_ERROR', 'Something went wrong.');
}

export function registerErrorHandlers(app: FastifyInstance, db: Database) {
  app.setNotFoundHandler(async () => {
    throw new NotFound();
  });
  app.setErrorHandler((error, request, reply) => {
    const result = publicError(error);
    if (result.statusCode >= 500) {
      const code = classifyActivityError(result.code);
      request.log.error(
        {
          code,
          errorType: error instanceof Error ? error.name : 'UnknownError',
          status: result.statusCode,
        },
        'Request failed',
      );
      requestActivity(
        request,
        'system.request.server_error',
        { actorType: 'api', errorCode: code },
        { status: result.statusCode },
      );
      const dependency = (
        {
          DATABASE_UNAVAILABLE: 'database',
          QUEUE_UNAVAILABLE: 'redis',
          STORAGE_UNAVAILABLE: 's3',
        } as const
      )[code as 'DATABASE_UNAVAILABLE' | 'QUEUE_UNAVAILABLE' | 'STORAGE_UNAVAILABLE'];
      if (dependency)
        requestActivity(
          request,
          'system.dependency.failed',
          {
            actorType: 'api',
            errorCode: code,
            dedupeKey: 'failure:' + dependency + ':' + Math.floor(Date.now() / 60000),
          },
          { dependency },
        );
    }
    if (result instanceof LastOwnerConflict)
      requestActivity(request, 'member.last_owner_blocked', { targetType: 'workspace' }, {});
    if (request.workspace && (result.statusCode === 403 || result.statusCode === 429)) {
      request.activity.aggregate(
        result.statusCode === 403 ? 'security.role.denied' : 'auth.rate_limited',
        { ...requestContext(request), workspaceId: request.workspace.id },
      );
    }
    if (result.statusCode === 429 && request.routeOptions.url === '/auth/login') {
      const body = request.body;
      if (
        body &&
        typeof body === 'object' &&
        'email' in body &&
        typeof body.email === 'string' &&
        body.email.length <= 254
      ) {
        void getUserByEmail(db, body.email.toLowerCase())
          .then((user) => {
            if (user)
              request.activity.account('auth.rate_limited', user.id, requestContext(request));
          })
          .catch(() => request.log.warn({ code: 'ACTIVITY_AUTH_LOOKUP_FAILED' }));
      }
    }
    return reply.code(result.statusCode).send({
      error: {
        code: result.code,
        message: result.message,
        requestId: request.id,
        ...result.details,
      },
    });
  });
}
