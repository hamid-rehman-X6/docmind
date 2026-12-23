import {
  countIndexedChunks,
  createConversation,
  deleteConversation,
  getConversationWithMessages,
  getMonthlyTokenUsage,
  getUsageSummary,
  getWorkspace,
  listChunksForDocument,
  listConversations,
  renameConversation,
  type Database,
} from '@docmind/db';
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

async function summarize(db: Database, workspaceId: string, query: z.output<typeof usageRange>) {
  const now = new Date();
  const to = query.to ? new Date(query.to) : now;
  const from = query.from
    ? new Date(query.from)
    : new Date(to.getTime() - Number(query.days) * 86_400_000);
  if (to <= from || to.getTime() - from.getTime() > 366 * 86_400_000)
    throw new BadRequest('Choose an increasing usage range of at most 366 days.');
  const [workspace, monthly, chunks, daily, operations, models] = await Promise.all([
    getWorkspace(db, workspaceId),
    getMonthlyTokenUsage(db, workspaceId, now),
    countIndexedChunks(db, workspaceId),
    getUsageSummary(db, workspaceId, from, to, 'day'),
    getUsageSummary(db, workspaceId, from, to, 'operation'),
    getUsageSummary(db, workspaceId, from, to, 'model'),
  ]);
  if (!workspace) throw new NotFound();
  const entries = (rows: typeof daily) =>
    Object.fromEntries(rows.map((row) => [row.key, Number(row.tokens)]));
  const days = entries(daily);
  const chart: { date: string; tokens: number }[] = [];
  for (const day = new Date(from); day < to; day.setUTCDate(day.getUTCDate() + 1)) {
    const date = day.toISOString().slice(0, 10);
    chart.push({ date, tokens: days[date] ?? 0 });
  }
  const lastDay = to.toISOString().slice(0, 10);
  if (chart.at(-1)?.date !== lastDay && to.getTime() % 86_400_000 !== 0)
    chart.push({ date: lastDay, tokens: days[lastDay] ?? 0 });
  return {
    tokens: daily.reduce((sum, row) => sum + Number(row.tokens), 0),
    cost: daily.reduce((sum, row) => sum + Number(row.cost), 0),
    chunks,
    daily: chart,
    operations: entries(operations),
    models: entries(models),
    quota: {
      used: monthly.totalTokens,
      quota: workspace.monthlyTokenQuota,
      resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
    },
    ...(query.groupBy
      ? {
          groups: { day: daily, operation: operations, model: models }[query.groupBy].map(
            ({ key, tokens, cost }) => ({ key, tokens: Number(tokens), cost: Number(cost) }),
          ),
        }
      : {}),
  };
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
          ...('retrievalDebug' in extra ? { retrievalDebug: extra.retrievalDebug } : {}),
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
  api.get('/usage', { schema: { params: wsParam, querystring: usageRange } }, (req) =>
    summarize(db, workspaceOf(req).id, req.query),
  );
}
