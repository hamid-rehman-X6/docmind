import {
  createConversation,
  deleteConversation,
  getConversationWithMessages,
  listChunksForDocument,
  listConversations,
  renameConversation,
  type Database,
} from '@docmind/db';
import { quotaMilestones } from '@docmind/shared';
import { citation, id, prompt } from '@docmind/shared/ui';
import {
  conversationQuery,
  pageQuery,
  titleRequest,
  usageRange,
} from '@docmind/shared/ui-requests';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError, BadRequest, Conflict, NotFound } from '../../errors.ts';
import { type AuthMiddleware, userIdOf, workspaceOf } from '../../security/middleware.ts';
import { type ZodProvider } from '../../validation.ts';
import { type ChatConfig, setupChat } from './config.ts';
import { streamChat } from './stream.ts';
import { summarize, usageCsv } from './usage.ts';
import { publicTrace, readRetrievalDetails } from './debug.ts';

import { requestActivity } from '../activity/service.ts';

const wsParam = z.object({ workspaceId: id });
const chatParam = wsParam.extend({ conversationId: id });
const documentParam = wsParam.extend({ documentId: id });
const cursorSchema = z.object({ at: z.iso.datetime(), id });
function timelineCursor(value: string | undefined) {
  if (!value) return;
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
  } catch {
    throw new BadRequest('Invalid pagination cursor.');
  }
}
function chunkCursor(value: string | undefined) {
  if (value === undefined) return;
  if (!/^\d{1,9}$/.test(value)) throw new BadRequest('Invalid pagination cursor.');
  return Number(value);
}

export function registerChatRoutes(
  app: FastifyInstance,
  db: Database,
  config: ChatConfig,
  auth: AuthMiddleware,
  deps = setupChat(config),
) {
  const api = app.withTypeProvider<ZodProvider>();
  app.addHook('preHandler', auth.authenticate);
  app.addHook('preHandler', auth.requireWorkspaceRole('member'));
  const throttle = app.createRateLimit({
    max: config.CHAT_USER_REQUESTS_PER_MINUTE,
    timeWindow: '1 minute',
    keyGenerator: (request) => 'chat-user:' + userIdOf(request),
  });
  async function limit(request: FastifyRequest) {
    const result = await throttle(request);
    if ('isExceeded' in result && result.isExceeded)
      throw new AppError(429, 'RATE_LIMITED', 'Too many chat requests.');
  }

  api.get(
    '/conversations',
    { schema: { params: wsParam, querystring: conversationQuery } },
    (req) =>
      listConversations(db, workspaceOf(req).id, userIdOf(req), {
        ...req.query,
        cursor: timelineCursor(req.query.cursor),
      }),
  );
  api.post(
    '/conversations',
    { schema: { params: wsParam, body: titleRequest.partial().optional() } },
    async (req, reply) => {
      const { id, title } = await createConversation(db, workspaceOf(req).id, {
        userId: userIdOf(req),
        title: req.body?.title ?? 'New conversation',
      });
      requestActivity(
        req,
        'chat.conversation.created',
        { targetType: 'conversation', targetId: id, correlationId: id },
        {},
      );
      return reply.code(201).send({ id, title });
    },
  );
  api.get(
    '/conversations/:conversationId',
    {
      schema: {
        params: chatParam,
        querystring: pageQuery.extend({ debug: z.literal('true').optional() }),
      },
    },
    async (req) => {
      const ws = workspaceOf(req);
      const row = await getConversationWithMessages(
        db,
        ws.id,
        req.params.conversationId,
        userIdOf(req),
        { limit: req.query.limit, cursor: timelineCursor(req.query.cursor) },
        config.CHAT_ALLOW_DEBUG && ws.role !== 'member' && req.query.debug === 'true',
      );
      if (!row) throw new NotFound('Conversation not found.');
      return {
        ...row,
        messages: row.messages.map(({ id, role, content, status, citations, ...extra }) => ({
          id,
          role,
          text: content,
          status,
          citations: citations.flatMap((value, i) => {
            if (!value || typeof value !== 'object') return [];
            const parsed = citation.safeParse({
              ...value,
              index: value.index ?? i + 1,
              filename: value.filename ?? 'Document',
            });
            return parsed.success ? [parsed.data] : [];
          }),
          ...('retrievalDebug' in extra
            ? { retrievalDebug: publicTrace(extra.retrievalDebug) }
            : {}),
        })),
      };
    },
  );
  api.patch(
    '/conversations/:conversationId',
    { schema: { params: chatParam, body: titleRequest } },
    async (req) => {
      const row = await renameConversation(
        db,
        workspaceOf(req).id,
        req.params.conversationId,
        userIdOf(req),
        req.body.title,
      );
      if (!row) throw new NotFound('Conversation not found.');
      requestActivity(
        req,
        'chat.conversation.renamed',
        { targetType: 'conversation', targetId: row.id, correlationId: row.id },
        {},
      );
      return { id: row.id, title: row.title };
    },
  );
  api.delete(
    '/conversations/:conversationId',
    { schema: { params: chatParam } },
    async (req, reply) => {
      const outcome = await deleteConversation(
        db,
        workspaceOf(req).id,
        req.params.conversationId,
        userIdOf(req),
        Math.max(600_000, config.CHAT_TIMEOUT_MS * 2),
      );
      if (outcome === 'missing') throw new NotFound('Conversation not found.');
      if (outcome === 'busy')
        throw new Conflict('Wait for the answer to finish before deleting this conversation.');
      requestActivity(
        req,
        'chat.conversation.deleted',
        {
          targetType: 'conversation',
          targetId: req.params.conversationId,
          correlationId: req.params.conversationId,
        },
        {},
      );
      return reply.code(204).send();
    },
  );
  api.post(
    '/conversations/:conversationId/messages',
    {
      bodyLimit: 64 * 1024,
      schema: { params: chatParam, body: prompt },
      preHandler: limit,
    },
    (req, reply) => streamChat(db, config, deps, req, reply, req.params.conversationId, req.body),
  );
  api.post(
    '/conversations/:conversationId/messages/:messageId/regenerate',
    {
      bodyLimit: 1024,
      schema: { params: chatParam.extend({ messageId: id }) },
      preHandler: limit,
    },
    (req, reply) =>
      streamChat(db, config, deps, req, reply, req.params.conversationId, {
        regenerate: req.params.messageId,
      }),
  );
  api.get(
    '/documents/:documentId/chunks',
    { schema: { params: documentParam, querystring: pageQuery } },
    async (req) => {
      const page = await listChunksForDocument(db, workspaceOf(req).id, req.params.documentId, {
        limit: req.query.limit,
        cursor: chunkCursor(req.query.cursor),
      });
      if (!page) throw new NotFound('Document not found.');
      return page;
    },
  );
  api.get(
    '/messages/:messageId/debug',
    {
      schema: { params: wsParam.extend({ messageId: id }) },
      preHandler: auth.requireWorkspaceRole('admin'),
    },
    async (req, reply) => {
      reply.header('cache-control', 'no-store');
      const trace = await readRetrievalDetails(
        db,
        workspaceOf(req).id,
        userIdOf(req),
        req.params.messageId,
      );
      requestActivity(req, 'security.debug.viewed', { targetType: 'conversation' }, {});
      return trace;
    },
  );
  api.get(
    '/usage/export.csv',
    {
      schema: { params: wsParam, querystring: usageRange },
      preHandler: auth.requireWorkspaceRole('admin'),
    },
    async (req, reply) => {
      requestActivity(
        req,
        'security.export.created',
        { targetType: 'export', targetLabel: 'workspace usage' },
        { format: 'csv' },
      );
      const stream = await usageCsv(db, workspaceOf(req).id, req.query);
      return reply
        .header('cache-control', 'no-store')
        .header('content-disposition', 'attachment; filename=docmind-usage.csv')
        .type('text/csv; charset=utf-8')
        .send(stream);
    },
  );
  api.get('/usage', { schema: { params: wsParam, querystring: usageRange } }, async (req) => {
    const result = await summarize(
      db,
      workspaceOf(req).id,
      req.query,
      workspaceOf(req).role !== 'member',
    );
    const { used, quota } = result.quota;
    for (const entry of quotaMilestones(used, quota))
      requestActivity(
        req,
        entry.action,
        { actorType: 'system', targetType: 'workspace', dedupeKey: entry.dedupeKey },
        entry.details,
      );
    return result;
  });
}
