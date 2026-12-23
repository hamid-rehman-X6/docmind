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

export function registerErrorHandlers(app: FastifyInstance) {
  app.setNotFoundHandler(async () => {
    throw new NotFound();
  });
  app.setErrorHandler((error, request, reply) => {
    const result = publicError(error);
    if (result.statusCode >= 500) request.log.error({ code: result.code }, 'Request failed');
    return reply
      .code(result.statusCode)
      .send({ error: { code: result.code, message: result.message, ...result.details } });
  });
}
