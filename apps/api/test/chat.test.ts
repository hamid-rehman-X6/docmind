import { randomBytes, randomUUID } from 'node:crypto';
import {
  addMessage,
  createDocument,
  createUserWithWorkspace,
  listMessages,
  recordUsage,
  replaceDocumentChunks,
  updateDocumentStatus,
} from '@docmind/db';
import { createTestDatabase, getOptionalDatabaseUrl } from '@docmind/db/testing';
import {
  conversation,
  conversationDetail,
  retrievalDetails,
  conversationPage,
  chunkPage,
  streamEvent,
  usage,
} from '@docmind/shared/ui';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { readConfig } from '../src/config.ts';
import { setupChat } from '../src/modules/chat/config.ts';
import { createAccessTokens } from '../src/security/access.ts';

const url = getOptionalDatabaseUrl();
describe.skipIf(!url)('chat over real HTTP and PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let deps: ReturnType<typeof setupChat>;
  let token: ReturnType<typeof createAccessTokens>;
  let address: string;
  let calls = 0;
  let activeProviderSignal: AbortSignal | undefined;
  beforeAll(async () => {
    fixture = await createTestDatabase(url!);
    const env = {
      ...process.env,
      DATABASE_URL: fixture.url,
      NODE_ENV: 'production',
      JWT_SECRET: randomBytes(32).toString('hex'),
      EMBEDDING_PROVIDER: 'fake',
      CHAT_PROVIDER: 'fake',
      CHAT_ALLOW_DEBUG: 'true',
      RERANKER: 'none',
      CHAT_USER_REQUESTS_PER_MINUTE: '4',
      CHAT_WORKSPACE_CONCURRENCY: '1',
      CHAT_MIN_SIMILARITY: '0.35',
    };
    const config = readConfig(env);
    deps = setupChat(config);
    const original = deps.llm.stream.bind(deps.llm);
    const complete = deps.llm.complete.bind(deps.llm);
    deps.llm.stream = (request, signal) => {
      calls++;
      activeProviderSignal = signal;
      return original(request, signal);
    };
    deps.llm.complete = (request, signal) => {
      calls++;
      return complete(request, signal);
    };
    token = createAccessTokens(config);
    app = buildApp({ env, chat: deps });
    address = await app.listen({ host: '127.0.0.1', port: 0 });
  }, 30_000);
  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await fixture?.dispose();
    }
  });

  async function tenant(quota = 100_000) {
    const slug = randomUUID();
    const { user, workspace } = await createUserWithWorkspace(fixture.db, {
      user: { name: 'Chat fixture', email: slug + '@example.test', passwordHash: 'fixture' },
      workspace: { name: 'Chat fixture', slug, monthlyTokenQuota: quota },
    });
    const authorization = 'Bearer ' + (await token.sign(user.id));
    return {
      user,
      workspace,
      authorization,
      send: (path: string, method = 'GET', body?: unknown, signal?: AbortSignal) =>
        fetch(address + '/workspaces/' + workspace.id + path, {
          method,
          signal,
          headers: { authorization, ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        }),
    };
  }
  type Space = Awaited<ReturnType<typeof tenant>>;

  async function create(space: Space, title?: string) {
    const response = await space.send('/conversations', 'POST', title ? { title } : {});
    expect(response.status).toBe(201);
    return conversation.parse(await response.json());
  }

  async function seed(space: Space, content: string, filename: string) {
    const db = fixture.db;
    const workspaceId = space.workspace.id;
    const document = await createDocument(db, workspaceId, {
      uploadedBy: space.user.id,
      filename,
      contentHash: randomBytes(32).toString('hex'),
      mimeType: 'text/plain',
      s3Key: randomUUID(),
      sizeBytes: content.length,
    });
    const { vectors } = await deps.embeddings.embed([content]);
    await replaceDocumentChunks(db, workspaceId, document.id, [
      {
        chunkIndex: 0,
        content,
        pageNumber: 1,
        sectionHeading: 'Evidence',
        tokenCount: 5,
        embedding: vectors[0]!,
      },
    ]);
    await updateDocumentStatus(db, workspaceId, document.id, 'indexed', null, {
      attempt: 0,
      embeddingModel: deps.embeddings.model,
    });
    return document;
  }

  function parseEvent(block: string) {
    const match = /^event: (\w+)\ndata: (.*)$/m.exec(block);
    return match ? [streamEvent.parse({ event: match[1], data: JSON.parse(match[2]!) })] : [];
  }

  async function collect(response: Response) {
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    return (await response.text()).split('\n\n').flatMap(parseEvent);
  }

  test('persists grounded citations and token counts, regenerates in place, previews and summarizes', async () => {
    const a = await tenant();
    const d = await seed(a, 'The handbook lists three onboarding requirements.', 'handbook.txt');
    await seed(a, 'The onboarding checklist belongs to a second document.', 'checklist.txt');
    const chat = await create(a, 'Onboarding');
    const route = '/conversations/' + chat.id;
    const first = await collect(
      await a.send(route + '/messages', 'POST', { content: 'onboarding', documentIds: [d.id] }),
    );
    expect(first[0]?.event).toBe('start');
    expect(first.some(({ event }) => event === 'token')).toBe(true);
    expect(first.at(-2)).toMatchObject({
      event: 'citations',
      data: [{ documentId: d.id, filename: 'handbook.txt', index: 1, page: 1 }],
    });
    const done = first.at(-1);
    if (!done || done.event !== 'done') throw new Error('Expected done.');
    expect(done.data.tokensIn).toBeGreaterThan(0);
    const saved = await listMessages(fixture.db, a.workspace.id, chat.id);
    expect(saved.at(-1)).toMatchObject({
      id: done.data.messageId,
      model: 'fake-chat-v1',
      content: expect.stringContaining('three'),
      status: 'complete',
      tokensIn: done.data.tokensIn,
      tokensOut: done.data.tokensOut,
    });
    expect(saved.at(-1)?.retrievalDebug?.candidates).toHaveLength(1);
    const normal = await (await a.send(route)).json();
    expect(normal.messages[1]).not.toHaveProperty('retrievalDebug');
    const debug = await (await a.send(route + '?debug=true')).json();
    expect(debug.messages[1]).toHaveProperty('retrievalDebug');
    const inspector = '/messages/' + done.data.messageId + '/debug';
    const details = await a.send(inspector);
    expect(retrievalDetails.parse(await details.json())).toMatchObject({
      reranker: 'none',
      candidates: [{ filename: 'handbook.txt', page: 1, fusedPosition: 1, finalPosition: 1 }],
    });
    const b = await tenant();
    expect((await b.send(inspector)).status).toBe(404);
    await a.send('/members', 'POST', { email: b.user.email, role: 'member' });
    const denied = await fetch(address + '/workspaces/' + a.workspace.id + inspector, {
      headers: { authorization: b.authorization },
    });
    expect(denied.status).toBe(403);
    const firstPage = conversationDetail.parse(await (await a.send(route + '?limit=1')).json());
    expect(firstPage.messages.map((m) => m.role)).toEqual(['assistant']);
    const older = conversationDetail.parse(
      await (await a.send(route + '?limit=1&cursor=' + firstPage.nextCursor)).json(),
    );
    expect(older.messages.map((m) => m.role)).toEqual(['user']);

    const regeneration = await collect(
      await a.send(route + '/messages/' + done.data.messageId + '/regenerate', 'POST'),
    );
    expect(regeneration.at(-1)).toMatchObject({
      event: 'done',
      data: { messageId: done.data.messageId },
    });
    expect(await listMessages(fixture.db, a.workspace.id, chat.id)).toHaveLength(2);
    expect((await a.send(route + '/messages/' + saved[0]?.id + '/regenerate', 'POST')).status).toBe(
      404,
    );
    const preview = chunkPage.parse(await (await a.send('/documents/' + d.id + '/chunks')).json());
    expect(preview.chunks).toEqual([
      { content: expect.stringContaining('three'), page: 1, heading: 'Evidence', tokenCount: 5 },
    ]);
    const response = await a.send('/usage?groupBy=operation');
    const payload = await response.json();
    const summary = usage.parse(payload);
    expect(summary.quota.used).toBeGreaterThan(done.data.tokensIn);
    expect(summary.operations).toHaveProperty('embed');
    expect(summary.operations).toHaveProperty('chat');
    expect(payload.groups.map((group: { key: string }) => group.key).sort()).toEqual([
      'chat',
      'embed',
    ]);
  });

  test('scopes lists, search, edits, messages, usage and previews to the authorized tenant and creator', async () => {
    const a = await tenant();
    const b = await tenant();
    const secret = await seed(a, 'Private only evidence', 'secret.txt');
    const chat = await create(a, 'Private research');
    await create(a, 'Private tasks');
    await create(a, 'Work');
    const page = conversationPage.parse(
      await (await a.send('/conversations?q=private&limit=1')).json(),
    );
    const next = conversationPage.parse(
      await (await a.send('/conversations?q=private&limit=1&cursor=' + page.nextCursor)).json(),
    );
    expect(page.conversations).toHaveLength(1);
    expect(next.conversations).toHaveLength(1);
    expect(page.conversations[0]?.id).not.toBe(next.conversations[0]?.id);
    expect((await b.send('/conversations/' + chat.id)).status).toBe(404);
    for (const suffix of [
      '/conversations/' + chat.id,
      '/conversations/' + chat.id + '/messages',
      '/documents/' + secret.id + '/chunks',
      '/usage',
    ]) {
      const method = suffix.endsWith('/messages') ? 'POST' : 'GET';
      const foreign = await fetch(address + '/workspaces/' + a.workspace.id + suffix, {
        method,
        headers: { authorization: b.authorization, 'content-type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ content: 'Private' }) : undefined,
      });
      expect(foreign.status).toBe(404);
      await foreign.text();
    }
    await a.send('/members', 'POST', { email: b.user.email, role: 'admin' });
    const admin = await fetch(
      address + '/workspaces/' + a.workspace.id + '/conversations/' + chat.id + '?debug=true',
      { headers: { authorization: b.authorization } },
    );
    expect(admin.status).toBe(404);
    const own = await create(b);
    const before = calls;
    const scoped = await collect(
      await b.send('/conversations/' + own.id + '/messages', 'POST', {
        content: 'Private',
        documentIds: [secret.id],
      }),
    );
    expect(scoped).toContainEqual({
      event: 'token',
      data: { text: "I couldn't find this in your documents." },
    });
    expect(scoped.at(-2)?.data).toEqual([]);
    expect(calls).toBe(before);
    expect((await a.send('/conversations/' + chat.id, 'PATCH', { title: 'Renamed' })).status).toBe(
      200,
    );
    expect((await a.send('/conversations/' + chat.id, 'DELETE')).status).toBe(204);
    expect((await a.send('/conversations/' + chat.id)).status).toBe(404);
  });

  test('rejects quota and rate limits before entering SSE', async () => {
    const a = await tenant(5);
    await recordUsage(fixture.db, a.workspace.id, {
      operation: 'embed',
      model: 'fake',
      tokensIn: 5,
      tokensOut: 0,
      costUsd: '0',
      latencyMs: 1,
    });
    const chat = await create(a);
    const before = calls;
    for (let i = 0; i < 4; i++) {
      const response = await a.send('/conversations/' + chat.id + '/messages', 'POST', {
        content: 'Question',
      });
      expect(response.status).toBe(402);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(await response.json()).toMatchObject({
        error: { code: 'QUOTA_EXCEEDED', resetsAt: expect.any(String) },
      });
    }
    expect(
      (await a.send('/conversations/' + chat.id + '/messages', 'POST', { content: 'Question' }))
        .status,
    ).toBe(429);
    expect(calls).toBe(before);
    expect(await listMessages(fixture.db, a.workspace.id, chat.id)).toHaveLength(0);
  });

  test('aborts an active provider, persists stopped text with usage and reports mid-stream errors safely', async () => {
    const a = await tenant();
    const question = 'Onboarding guide [simulate slow] [simulate error]';
    await seed(a, question, 'guide.txt');
    const chat = await create(a);
    const other = await create(a);
    const abort = new AbortController();
    const response = await a.send(
      '/conversations/' + chat.id + '/messages',
      'POST',
      { content: question },
      abort.signal,
    );
    const reader = response.body!.getReader();
    let received = '';
    while (!received.includes('event: token')) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Expected a streamed token.');
      received += new TextDecoder().decode(value);
    }
    expect(
      (await a.send('/conversations/' + other.id + '/messages', 'POST', { content: 'onboarding' }))
        .status,
    ).toBe(429);
    abort.abort();
    await reader.cancel().catch(() => undefined);
    await expect
      .poll(async () => (await listMessages(fixture.db, a.workspace.id, chat.id)).at(-1)?.status)
      .toBe('stopped');
    expect(activeProviderSignal?.aborted).toBe(true);
    const [user, assistant] = await listMessages(fixture.db, a.workspace.id, chat.id);
    expect(user?.role).toBe('user');
    expect(assistant?.content).toBeTruthy();
    expect(assistant?.tokensOut).toBeGreaterThan(0);
    const older = await addMessage(fixture.db, a.workspace.id, chat.id, {
      role: 'assistant',
      content: 'A newer answer.',
    });
    expect(
      (
        await a.send(
          '/conversations/' + chat.id + '/messages/' + assistant?.id + '/regenerate',
          'POST',
        )
      ).status,
    ).toBe(404);
    expect(older.id).not.toBe(assistant?.id);
    const failed = await collect(
      await a.send('/conversations/' + other.id + '/messages', 'POST', { content: question }),
    );
    expect(failed.at(-1)).toMatchObject({ event: 'error', data: { code: 'GENERATION_FAILED' } });
    expect((await listMessages(fixture.db, a.workspace.id, other.id)).at(-1)).toMatchObject({
      status: 'error',
      content: expect.any(String),
    });
  }, 15_000);
});
