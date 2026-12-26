import { workspaceRole, type Database } from '@docmind/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { userIdOf, workspaceOf, type AuthMiddleware } from '../../security/middleware.ts';
import type { ZodProvider } from '../../validation.ts';
import { emailSchema, workspaceNameSchema } from '../auth/schemas.ts';
import { createWorkspaceService } from './service.ts';

import { auditRequest, requestActivity, requestContext } from '../activity/service.ts';

const workspaceParams = z.object({ workspaceId: z.uuid() });
const memberParams = workspaceParams.extend({ userId: z.uuid() });
const workspaceBody = z.strictObject({ name: workspaceNameSchema });
const roleSchema = z.enum(workspaceRole.enumValues);

export async function registerWorkspaceRoutes(
  app: FastifyInstance,
  db: Database,
  middleware: AuthMiddleware,
) {
  const routes = app.withTypeProvider<ZodProvider>();
  const service = createWorkspaceService(db);
  routes.addHook('preHandler', middleware.authenticate);

  routes.post('/', { schema: { body: workspaceBody } }, async (request, reply) => {
    const workspace = await service.create(userIdOf(request), request.body.name);
    request.activity.emit('workspace.created', {
      ...requestContext(request),
      workspaceId: workspace.id,
      targetType: 'workspace',
      targetId: workspace.id,
      targetLabel: workspace.name,
      details: {},
    });
    return reply.code(201).send(workspace);
  });

  routes.get('/', async (request) => ({ workspaces: await service.list(userIdOf(request)) }));

  routes.get(
    '/:workspaceId',
    {
      schema: { params: workspaceParams },
      preHandler: middleware.requireWorkspaceRole('member'),
    },
    async (request) => service.get(workspaceOf(request)),
  );

  routes.patch(
    '/:workspaceId',
    {
      schema: { params: workspaceParams, body: workspaceBody },
      preHandler: middleware.requireWorkspaceRole('admin'),
    },
    async (request) => {
      const row = await service.rename(
        workspaceOf(request).id,
        userIdOf(request),
        request.body.name,
      );
      requestActivity(
        request,
        'workspace.renamed',
        { targetType: 'workspace', targetId: row.id, targetLabel: row.name },
        {},
      );
      return row;
    },
  );

  routes.delete(
    '/:workspaceId',
    {
      schema: {
        params: workspaceParams,
        body: z.strictObject({ confirmName: z.string().min(1).max(120) }),
      },
      preHandler: middleware.requireWorkspaceRole('owner'),
    },
    async (request, reply) => {
      await service.delete(
        workspaceOf(request).id,
        userIdOf(request),
        request.body.confirmName,
        auditRequest(
          request,
          'workspace.deleted-requested',
          { targetType: 'workspace', targetId: workspaceOf(request).id },
          {},
        ),
      );
      return reply.code(204).send();
    },
  );

  routes.get(
    '/:workspaceId/members',
    {
      schema: { params: workspaceParams },
      preHandler: middleware.requireWorkspaceRole('member'),
    },
    async (request) => ({ members: await service.members(workspaceOf(request).id) }),
  );

  routes.post(
    '/:workspaceId/members',
    {
      schema: {
        params: workspaceParams,
        body: z.strictObject({ email: emailSchema, role: roleSchema }),
      },
      preHandler: middleware.requireWorkspaceRole('admin'),
    },
    async (request, reply) => {
      const member = await service.addMember(
        workspaceOf(request).id,
        userIdOf(request),
        request.body.email,
        request.body.role,
      );
      requestActivity(
        request,
        'member.added',
        { targetType: 'member', targetId: member.userId, targetLabel: member.name },
        { role: member.role },
      );
      return reply.code(201).send(member);
    },
  );

  routes.patch(
    '/:workspaceId/members/:userId',
    {
      schema: { params: memberParams, body: z.strictObject({ role: roleSchema }) },
      preHandler: middleware.requireWorkspaceRole('owner'),
    },
    async (request) =>
      service.changeRole(
        workspaceOf(request).id,
        userIdOf(request),
        request.params.userId,
        request.body.role,
        auditRequest(
          request,
          'member.role.changed',
          { targetType: 'member', targetId: request.params.userId },
          { role: request.body.role },
        ),
      ),
  );

  routes.delete(
    '/:workspaceId/members/:userId',
    {
      schema: { params: memberParams },
      preHandler: middleware.requireWorkspaceRole('member'),
    },
    async (request, reply) => {
      const action = userIdOf(request) === request.params.userId ? 'member.left' : 'member.removed';
      await service.removeMember(
        workspaceOf(request).id,
        userIdOf(request),
        request.params.userId,
        auditRequest(
          request,
          action,
          { targetType: 'member', targetId: request.params.userId },
          {},
        ),
      );
      return reply.code(204).send();
    },
  );
}
