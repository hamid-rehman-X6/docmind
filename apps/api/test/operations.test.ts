import { randomBytes, randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import {
  beginDocumentIngestion,
  createDocument,
  createUserWithWorkspace,
  queueDocument,
  recordUsage,
  updateDocumentStatus,
  withLockedDocument,
} from '@docmind/db';
import { createTestDatabase, getOptionalDatabaseUrl } from '@docmind/db/testing';
import { QUEUE_NAMES } from '@docmind/shared';
import { bulkRetryResult, queuePage, queueStats, usage } from '@docmind/shared/ui';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { readConfig } from '../src/config.ts';
import { createAccessTokens } from '../src/security/access.ts';

const url = getOptionalDatabaseUrl();
describe.skipIf(!url)('workspace operations', () => {
  let fixture: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let queue: Queue;
  let access: ReturnType<typeof createAccessTokens>;
  beforeAll(async () => {
    fixture = await createTestDatabase(url!);
    const env = {
      ...process.env,
      DATABASE_URL: fixture.url,
      NODE_ENV: 'production',
      JWT_SECRET: randomBytes(32).toString('hex'),
      EMBEDDING_PROVIDER: 'fake',
      CHAT_PROVIDER: 'fake',
      RERANKER: 'none',
      QUEUE_PREFIX: 'ops-' + randomUUID(),
    };
    const config = readConfig(env);
    access = createAccessTokens(config);
    queue = new Queue(QUEUE_NAMES.ingestion, {
      prefix: config.QUEUE_PREFIX,
      connection: { url: config.REDIS_URL },
    });
    app = buildApp({ env });
    await app.ready();
  }, 30_000);
  afterAll(async () => {
    try {
      await app?.close();
      await queue?.obliterate({ force: true });
    } finally {
      await queue?.close();
      await fixture?.dispose();
    }
  }, 30_000);
  async function tenant(name = 'Audit fixture') {
    const guid = randomUUID();
    const { user, workspace } = await createUserWithWorkspace(fixture.db, {
      user: { name, email: guid + '@example.test', passwordHash: 'disabled' },
      workspace: { name: 'Ops fixture', slug: guid, monthlyTokenQuota: 100 },
    });
    const authorization = 'Bearer ' + (await access.sign(user.id));
    return {
      user,
      workspace,
      authorization,
      send: (path: string, method: 'GET' | 'POST' = 'GET', payload?: object) =>
        app.inject({
          method,
          url: '/workspaces/' + workspace.id + path,
          headers: { authorization },
          payload,
        }),
    };
  }
  type Tenant = Awaited<ReturnType<typeof tenant>>;
  async function doc(account: Tenant, filename: string, status: 'failed' | 'queued' | 'indexed') {
    const db = fixture.db,
      workspaceId = account.workspace.id;
    const row = await createDocument(db, workspaceId, {
      uploadedBy: account.user.id,
      filename,
      contentHash: randomBytes(32).toString('hex'),
      mimeType: 'text/plain',
      s3Key: 'internal-secret-object',
      sizeBytes: 10,
    });
    if (status === 'queued') {
      await withLockedDocument(db, workspaceId, row.id, (tx) =>
        queueDocument(tx, workspaceId, row.id, 0),
      );
      return row;
    }
    if (status === 'indexed') {
      await withLockedDocument(db, workspaceId, row.id, (tx) =>
        queueDocument(tx, workspaceId, row.id, 0),
      );
      const started = await beginDocumentIngestion(db, workspaceId, row.id);
      return (await updateDocumentStatus(db, workspaceId, row.id, 'indexed', null, {
        attempt: started!.attempts,
        indexedAt: new Date(),
      }))!;
    }
    return (await updateDocumentStatus(
      db,
      workspaceId,
      row.id,
      'failed',
      'internal stack trace secret',
    ))!;
  }

  test('counts workspace documents, safely enriches failures, and retries explicit snapshots at most once', async () => {
    const a = await tenant(),
      b = await tenant();
    const own = await doc(a, 'own.txt', 'failed'),
      second = await doc(a, 'retry.txt', 'failed');
    const foreign = await doc(b, 'foreign.txt', 'failed');
    await doc(a, 'waiting.txt', 'queued');
    await doc(a, 'finished.txt', 'indexed');
    const crossed = await queue.add(
      'ingest',
      { workspaceId: b.workspace.id, documentId: own.id },
      { jobId: own.id },
    );
    const readyRedis = await queue.client;
    await readyRedis.hset(queue.toKey(crossed.id!), {
      failedReason: 'Document parsing timed out.',
    });
    const correct = await queue.add(
      'ingest',
      { workspaceId: a.workspace.id, documentId: second.id },
      { jobId: second.id },
    );
    await readyRedis.hset(queue.toKey(correct.id!), { failedReason: 'Stack token: secret-test' });
    const path = '/admin/queue';
    const stats = queueStats.parse((await a.send(path + '/stats')).json());
    expect(stats.counts).toMatchObject({ failed: 2, queued: 1, indexed: 1, embedding: 0 });
    expect(stats.failureRate).toBeCloseTo(2 / 3);
    expect(stats.averageMs).toBeGreaterThanOrEqual(0);
    expect(stats.p95Ms).toBeGreaterThanOrEqual(0);
    const result = await a.send(path + '/failed?limit=2');
    const page = queuePage.parse(result.json());
    expect(page.items.map((row) => row.id)).not.toContain(foreign.id);
    expect(page.items.find((row) => row.id === own.id)?.failureCategory).toBeNull();
    expect(page.items.find((row) => row.id === second.id)?.failureCategory).toBe(
      'ingestion_failed',
    );
    expect(result.body).not.toMatch(/internal stack|secret-test|secret-object/);
    expect(queuePage.parse((await a.send(path + '/recent?limit=1')).json()).hasMore).toBe(true);

    expect(
      (
        await a.send(path + '/retry-all', 'POST', {
          confirm: true,
          documents: Array.from({ length: 51 }, () => ({ id: randomUUID(), attempts: 0 })),
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await a.send(path + '/retry-all', 'POST', {
          confirm: false,
          documents: [{ id: second.id, attempts: second.attempts }],
        })
      ).statusCode,
    ).toBe(400);
    const payload = {
      confirm: true,
      documents: [
        { id: foreign.id, attempts: foreign.attempts },
        { id: second.id, attempts: second.attempts },
      ],
    };
    expect(
      bulkRetryResult.parse((await a.send(path + '/retry-all', 'POST', payload)).json()),
    ).toEqual({ retried: 1, skipped: 1, unavailable: 0 });
    expect(
      bulkRetryResult.parse((await a.send(path + '/retry-all', 'POST', payload)).json()),
    ).toEqual({ retried: 0, skipped: 2, unavailable: 0 });
    expect(queueStats.parse((await b.send(path + '/stats')).json()).counts.failed).toBe(1);
    expect(
      (await a.send('/members', 'POST', { email: b.user.email, role: 'member' })).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          url: '/workspaces/' + a.workspace.id + path + '/failed',
          headers: { authorization: b.authorization },
        })
      ).statusCode,
    ).toBe(403);
  });

  test('includes admin usage breakdowns and protects the CSV export', async () => {
    const a = await tenant('=audit'),
      b = await tenant();
    await recordUsage(fixture.db, a.workspace.id, {
      userId: a.user.id,
      operation: 'rerank',
      model: '@private',
      detail: 'rerank',
      tokensIn: 80,
      tokensOut: 0,
      costUsd: '0.125',
      latencyMs: 4,
    });
    const admin = usage.parse((await a.send('/usage?days=7')).json());
    expect(admin.quotaStatus).toBe('warning');
    expect(admin.operations).toMatchObject({ rerank: 80, chat: 0, embed: 0 });
    expect(admin.operationCosts.rerank).toBe(0.125);
    expect(admin.topUsers?.[0]).toMatchObject({ name: '=audit', tokens: 80, cost: 0.125 });
    expect(admin.daily.some((row) => row.tokens === 0)).toBe(true);
    const csv = await a.send('/usage/export.csv');
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain('"\'=audit"');
    expect(csv.body).toContain('"\'@private"');
    expect((await b.send('/usage/export.csv')).body).not.toContain('@private');
    expect(
      (
        await app.inject({
          url: '/workspaces/' + a.workspace.id + '/usage/export.csv',
          headers: { authorization: b.authorization },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await a.send('/members', 'POST', { email: b.user.email, role: 'member' })).statusCode,
    ).toBe(201);
    const member = await app.inject({
      url: '/workspaces/' + a.workspace.id + '/usage',
      headers: { authorization: b.authorization },
    });
    expect(usage.parse(member.json()).topUsers).toBeUndefined();
    expect(
      (
        await app.inject({
          url: '/workspaces/' + a.workspace.id + '/usage/export.csv',
          headers: { authorization: b.authorization },
        })
      ).statusCode,
    ).toBe(403);
  });
});
