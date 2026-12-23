import { once } from 'node:events';
import {
  listRecentMessages,
  recordUsage,
  searchChunksByKeyword,
  searchChunksByVector,
  startChat,
  updateMessage,
  type Database,
  type StartChat,
} from '@docmind/db';
import { answerQuestion, generationError } from '@docmind/rag';
import type { StreamEvent } from '@docmind/shared/ui';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError, Conflict, NotFound } from '../../errors.ts';
import { userIdOf, workspaceOf } from '../../security/middleware.ts';
import type { ChatConfig } from './config.ts';
import type { setupChat } from './config.ts';

export async function streamChat(
  db: Database,
  config: ChatConfig,
  deps: ReturnType<typeof setupChat>,
  request: FastifyRequest,
  reply: FastifyReply,
  conversationId: string,
  input: StartChat['input'],
) {
  const workspaceId = workspaceOf(request).id;
  const userId = userIdOf(request);
  const run = await startChat(db, workspaceId, {
    userId,
    conversationId,
    input,
    concurrency: config.CHAT_WORKSPACE_CONCURRENCY,
    staleMs: Math.max(600_000, config.CHAT_TIMEOUT_MS * 2),
  });
  if ('error' in run) {
    if (run.error === 'missing') throw new NotFound('Conversation or message not found.');
    if (run.error === 'busy')
      throw new Conflict('An answer is already streaming for this conversation.');
    if (run.error === 'capacity')
      throw new AppError(429, 'CHAT_BUSY', 'This workspace is already generating answers.');
    throw new AppError(
      402,
      'QUOTA_EXCEEDED',
      'The workspace has reached its monthly token quota.',
      { resetsAt: run.resetsAt },
    );
  }
  const raw = reply.raw;
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  raw.on('close', disconnect);
  raw.on('error', disconnect);
  if (raw.destroyed) disconnect();

  const deadline = setTimeout(
    () => controller.abort(new DOMException('Chat timed out.', 'TimeoutError')),
    config.CHAT_TIMEOUT_MS,
  );
  const signal = controller.signal;
  const send = async (entry: StreamEvent) => {
    if (raw.destroyed || raw.writableEnded) return;
    if (
      !raw.write('event: ' + entry.event + '\ndata: ' + JSON.stringify(entry.data) + '\n\n') &&
      !signal.aborted
    )
      await once(raw, 'drain', { signal }).catch(() => undefined);
  };

  reply.hijack();
  if (!raw.destroyed) {
    for (const [name, value] of Object.entries(reply.getHeaders()))
      if (value !== undefined) raw.setHeader(name, value);
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    raw.flushHeaders();
  }
  const heartbeat = setInterval(() => {
    if (!raw.destroyed && !raw.writableEnded && !raw.writableNeedDrain)
      raw.write(': heartbeat\n\n');
  }, 15_000);
  const question = run.user.content;
  const searchQuestion =
    config.CHAT_PROVIDER === 'fake'
      ? question.replace(/\[simulate (slow|error)\]/g, '').trim() || question
      : question;
  const pipeline = answerQuestion(
    { messageId: run.assistant.id, question, searchQuestion, signal },
    {
      ...deps,
      history: (limit) => listRecentMessages(db, workspaceId, conversationId, run.user.id, limit),
      vectors: (embedding, limit) =>
        searchChunksByVector(
          db,
          workspaceId,
          embedding,
          limit,
          run.documentIds,
          deps.embeddings.model,
        ),
      keywords: (query, limit) =>
        searchChunksByKeyword(db, workspaceId, query, limit, run.documentIds),
      record: (usage) => recordUsage(db, workspaceId, { ...usage, conversationId, userId }),
      now: () => Date.now(),
      log: (code) => request.log.warn({ code }, 'Chat pipeline event'),
    },
  );
  let partial = '';
  try {
    await send({ event: 'start', data: { messageId: run.assistant.id } });
    const terminal: StreamEvent[] = [];
    while (true) {
      const next = await pipeline.next();
      if (next.done) {
        const result = next.value;
        const update = {
          ...result,
          status:
            signal.aborted && signal.reason?.name !== 'TimeoutError'
              ? ('stopped' as const)
              : result.status,
        };
        const saved = await updateMessage(
          db,
          workspaceId,
          conversationId,
          run.assistant.id,
          run.assistant.updatedAt,
          update,
        );
        if (!saved) throw new Error('Chat snapshot was superseded.');
        for (const event of terminal) await send(event);
        break;
      }
      if (next.value.event === 'token') {
        partial += next.value.data.text;
        await send(next.value);
      } else terminal.push(next.value);
    }
  } catch {
    request.log.error({ code: 'CHAT_STREAM_FAILURE' }, 'Chat stream failed');
    controller.abort();
    await pipeline
      .return({
        content: '',
        citations: [],
        status: 'error',
        model: null,
        latencyMs: 0,
        retrievalDebug: { timings: {}, candidates: [] },
        tokensIn: 0,
        tokensOut: 0,
      })
      .catch(() => undefined);
    await updateMessage(
      db,
      workspaceId,
      conversationId,
      run.assistant.id,
      run.assistant.updatedAt,
      { status: 'error', content: partial },
    ).catch(() => undefined);
    await send({ event: 'error', data: generationError }).catch(() => undefined);
  } finally {
    clearTimeout(deadline);
    clearInterval(heartbeat);
    if (!raw.destroyed) raw.end();
    raw.off('close', disconnect);
    raw.off('error', disconnect);
  }
}
