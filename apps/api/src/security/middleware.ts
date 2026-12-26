import { getMembership, hasWorkspaceRole, type Database, type WorkspaceRole } from '@docmind/db';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BadRequest, Forbidden, NotFound, Unauthorized } from '../errors.ts';
import type { AccessTokens } from './access.ts';

declare module 'fastify' {
  interface FastifyRequest {
    user: { id: string; name?: string } | null;
    workspace: { id: string; role: WorkspaceRole } | null;
  }
}

export function userIdOf(request: FastifyRequest) {
  if (!request.user) throw new Unauthorized();
  return request.user.id;
}

export function workspaceOf(request: FastifyRequest) {
  if (!request.workspace) throw new NotFound('Workspace not found.');
  return request.workspace;
}

export function createAuthMiddleware(db: Database, access: AccessTokens) {
  async function authenticate(request: FastifyRequest) {
    const token = request.headers.authorization?.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!token) throw new Unauthorized();

    try {
      request.user = { id: await access.verify(token) };
    } catch {
      throw new Unauthorized();
    }
  }

  function requireWorkspaceRole(minimum: WorkspaceRole) {
    return async (request: FastifyRequest) => {
      const parsed = z.object({ workspaceId: z.uuid() }).safeParse(request.params);
      if (!parsed.success) throw new BadRequest();
      const workspaceId = parsed.data.workspaceId;
      const membership = await getMembership(db, userIdOf(request), workspaceId);
      if (!membership) throw new NotFound('Workspace not found.');
      request.workspace = { id: workspaceId, role: membership.role };
      if (!hasWorkspaceRole(membership.role, minimum)) throw new Forbidden();
    };
  }

  return { authenticate, requireWorkspaceRole };
}

export type AuthMiddleware = ReturnType<typeof createAuthMiddleware>;
