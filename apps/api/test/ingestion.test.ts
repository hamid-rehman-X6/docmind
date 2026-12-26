import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Writable } from 'node:stream';
import {
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  createUserWithWorkspace,
  getDocument,
  getMonthlyTokenUsage,
  searchChunksByKeyword,
} from '@docmind/db';
import { createTestDatabase, getOptionalDatabaseUrl } from '@docmind/db/testing';
import { FakeEmbeddingProvider, type EmbeddingProvider } from '@docmind/rag';
import { ingestionJobOptions, QUEUE_NAMES } from '@docmind/shared';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { readWorkerConfig, type WorkerConfig } from '../../worker/src/config.ts';
import { startIngestionWorker } from '../../worker/src/worker.ts';
import { buildApp } from '../src/app.ts';
import { readConfig } from '../src/config.ts';
import { createAccessTokens } from '../src/security/access.ts';

const databaseUrl = getOptionalDatabaseUrl();
const file = Buffer.from('# Handbook\n\nThe roadmap contains a project handbook.');
const uploadResult = z.object({
  documentId: z.uuid(),
  uploadUrl: z.url(),
  headers: z.record(z.string(), z.string()),
});
const failure = 'Document ingestion failed. Please retry.';

describe.skipIf(!databaseUrl)('ingestion across API, MinIO, PostgreSQL and BullMQ', () => {
  let fixture: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  let config: WorkerConfig;
  let queue: Queue;
  let s3: S3Client;
  let access: ReturnType<typeof createAccessTokens>;
  let prefix: string;
  const fake = new FakeEmbeddingProvider();
  const runners: ReturnType<typeof startIngestionWorker>[] = [];
  const logLines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      logLines.push(chunk.toString());
      done();
    },
  });

  beforeAll(async () => {
    if (!databaseUrl) throw new Error('Expected an integration database.');
    if (
      !['127.0.0.1', 'localhost'].includes(
        new URL(process.env.S3_ENDPOINT ?? 'http://invalid.test').hostname,
      )
    ) {
      throw new Error('Ingestion integration tests require local MinIO.');
    }
    fixture = await createTestDatabase(databaseUrl);
    prefix = `docmind-worker-${randomUUID()}`;
    const env = {
      ...process.env,
      DATABASE_URL: fixture.url,
      NODE_ENV: 'test',
      JWT_SECRET: randomBytes(32).toString('hex'),
      EMBEDDING_PROVIDER: 'fake',
      S3_BUCKET: prefix,
      QUEUE_PREFIX: prefix,
    };
    config = readWorkerConfig(env);
    access = createAccessTokens(readConfig(env));
    s3 = new S3Client({
      endpoint: config.S3_ENDPOINT,
      region: config.S3_REGION,
      forcePathStyle: config.S3_FORCE_PATH_STYLE,
      credentials:
        config.S3_ACCESS_KEY && config.S3_SECRET_KEY
          ? { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY }
          : undefined,
    });
    queue = new Queue(QUEUE_NAMES.ingestion, { prefix, connection: { url: config.REDIS_URL } });
    app = buildApp({ env, logStream: stream });
    await app.ready();
  }, 30_000);

  afterAll(async () => {
    try {
      await Promise.all(runners.map((runner) => runner.close()));
      await app?.close();
      await queue?.obliterate();
      if (s3) {
        const { Contents = [] } = await s3.send(new ListObjectsV2Command({ Bucket: prefix }));
        if (Contents.length)
          await s3.send(
            new DeleteObjectsCommand({
              Bucket: prefix,
              Delete: { Objects: Contents.map(({ Key }) => ({ Key })) },
            }),
          );
        await s3.send(new DeleteBucketCommand({ Bucket: prefix }));
      }
    } finally {
      await queue?.close();
      s3?.destroy();
      await fixture?.dispose();
    }
  }, 30_000);

  async function tenant(monthlyTokenQuota = 100_000) {
    const slug = randomUUID();
    const { user, workspace } = await createUserWithWorkspace(fixture.db, {
      user: { email: `${slug}@example.test`, name: 'Fixture', passwordHash: randomUUID() },
      workspace: { name: 'Ingestion', slug, monthlyTokenQuota },
    });
    return {
      workspaceId: workspace.id,
      base: `/workspaces/${workspace.id}/documents`,
      authorization: `Bearer ${await access.sign(user.id)}`,
    };
  }

  type Tenant = Awaited<ReturnType<typeof tenant>>;
  async function activityFor(account: Tenant, documentId: string) {
    const response = await app.inject({
      method: 'GET',
      url:
        '/workspaces/' +
        account.workspaceId +
        '/activity?targetType=document&targetId=' +
        documentId,
      headers: { authorization: account.authorization },
    });
    expect(response.statusCode).toBe(200);
    return response.json<{
      items: {
        action: string;
        correlationId: string;
        errorCode: string | null;
        hint: string | null;
        summary: string;
      }[];
    }>().items;
  }

  async function submit(account: Tenant, buffer = file, mimeType = 'text/markdown') {
    const reserve = await app.inject({
      method: 'POST',
      url: `${account.base}/upload-url`,
      headers: { authorization: account.authorization },
      payload: {
        filename: mimeType === 'application/pdf' ? 'fixture.pdf' : 'handbook.md',
        mimeType,
        sizeBytes: buffer.byteLength,
        sha256: createHash('sha256').update(buffer).digest('hex'),
      },
    });
    expect(reserve.statusCode).toBe(201);
    const { documentId, uploadUrl, headers } = uploadResult.parse(reserve.json());
    const put = await fetch(uploadUrl, { method: 'PUT', headers, body: new Uint8Array(buffer) });
    expect(put.status).toBe(200);
    const complete = await app.inject({
      method: 'POST',
      url: `${account.base}/${documentId}/complete`,
      headers: { authorization: account.authorization },
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.json()).toMatchObject({ status: 'queued' });
    const row = await getDocument(fixture.db, account.workspaceId, documentId);
    if (!row) throw new Error('Expected a queued document.');
    return row;
  }

  async function withWorker(
    run: (runner: ReturnType<typeof startIngestionWorker>) => Promise<void>,
    embeddings = fake as EmbeddingProvider,
  ) {
    const runner = startIngestionWorker(config, { embeddings, logStream: stream });
    runners.push(runner);
    try {
      await run(runner);
    } finally {
      await runner.close();
    }
  }

  async function waitForJob(id: string, state: 'completed' | 'failed') {
    await vi.waitFor(async () => expect(await (await queue.getJob(id))?.getState()).toBe(state), {
      timeout: 15_000,
      interval: 100,
    });
    const job = await queue.getJob(id);
    if (!job) throw new Error('Expected a completed or failed job.');
    return job;
  }

  test('indexes a real upload, records usage, and ignores redelivery across tenant boundaries', async () => {
    const a = await tenant();
    const b = await tenant();
    const row = await submit(a);
    await withWorker(async () => {
      const job = await waitForJob(row.id, 'completed');
      const document = await getDocument(fixture.db, a.workspaceId, row.id);
      expect(document).toMatchObject({
        status: 'indexed',
        pageCount: 1,
        attempts: 1,
        errorMessage: null,
      });
      expect(document?.processingStartedAt).toBeInstanceOf(Date);
      expect(document?.indexedAt?.getTime()).toBeGreaterThanOrEqual(
        document!.processingStartedAt!.getTime(),
      );
      const results = await searchChunksByKeyword(fixture.db, a.workspaceId, 'handbook', 10);
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        workspaceId: a.workspaceId,
        documentId: row.id,
        pageNumber: 1,
        sectionHeading: 'Handbook',
      });
      expect(results[0]?.tokenCount).toBeGreaterThan(0);
      expect(await searchChunksByKeyword(fixture.db, b.workspaceId, 'handbook', 10)).toEqual([]);
      const usage = await getMonthlyTokenUsage(fixture.db, a.workspaceId);
      expect(usage.tokensIn).toBeGreaterThan(0);
      await job.remove();
      await queue.add(
        'ingest',
        { documentId: row.id, workspaceId: a.workspaceId },
        { ...ingestionJobOptions, jobId: row.id },
      );
      await waitForJob(row.id, 'completed');
      expect(await searchChunksByKeyword(fixture.db, a.workspaceId, 'handbook', 10)).toEqual(
        results,
      );
      expect(await getMonthlyTokenUsage(fixture.db, a.workspaceId)).toEqual(usage);
      const stages = logLines
        .map((line) => JSON.parse(line))
        .filter((line: { documentId?: string }) => line.documentId === row.id)
        .map((line: { stage: string }) => line.stage);
      expect(stages).toEqual([
        'download',
        'parsing',
        'chunking',
        'embedding',
        'indexed',
        'skipped',
      ]);
      expect(logLines.join('')).not.toContain('The roadmap contains');
      await vi.waitFor(async () => {
        const events = await activityFor(a, row.id);
        expect(events.map((event) => event.action).reverse()).toEqual([
          'document.upload.requested',
          'document.upload.completed',
          'ingestion.queued',
          'ingestion.started',
          'ingestion.stage.parsing.completed',
          'ingestion.stage.chunking.completed',
          'ingestion.stage.embedding.completed',
          'ingestion.indexed',
        ]);
        expect(events.every((event) => event.correlationId === row.id)).toBe(true);
        expect(JSON.stringify(events)).not.toContain('The roadmap contains');
      });
      expect(await activityFor(b, row.id)).toEqual([]);
    });
  }, 25_000);

  test('fails permanently on hash mismatch, corrupt PDF, no extractable PDF text, quota, and invalid job payload', async () => {
    const a = await tenant();
    const tampered = await submit(a);
    await s3.send(
      new PutObjectCommand({
        Bucket: prefix,
        Key: tampered.s3Key,
        Body: 'Different bytes',
        ContentType: 'text/markdown',
      }),
    );
    const pdf = async (name: string) =>
      readFile(new URL(`../../../packages/rag/test/fixtures/${name}`, import.meta.url));
    const corrupt = await submit(a, await pdf('corrupt.pdf'), 'application/pdf');
    const blank = await submit(a, await pdf('empty.pdf'), 'application/pdf');
    const low = await tenant(1);
    const quota = await submit(low);
    const invalid = randomUUID();
    await queue.add(
      'ingest',
      { documentId: 'invalid' },
      { ...ingestionJobOptions, jobId: invalid },
    );
    await withWorker(async () => {
      const cases = [
        [a.workspaceId, tampered.id, 'File content does not match the uploaded hash'],
        [
          a.workspaceId,
          corrupt.id,
          'The document could not be read. Check that the file is valid and unencrypted.',
        ],
        [
          a.workspaceId,
          blank.id,
          'No extractable text (scanned document?). OCR is not supported yet.',
        ],
        [low.workspaceId, quota.id, 'Monthly token quota exceeded'],
      ] as const;
      for (const [workspaceId, id, errorMessage] of cases) {
        expect((await waitForJob(id, 'failed')).attemptsMade).toBe(1);
        expect(await getDocument(fixture.db, workspaceId, id)).toMatchObject({
          status: 'failed',
          errorMessage,
          attempts: 1,
        });
      }
      expect((await waitForJob(invalid, 'failed')).attemptsMade).toBe(1);
      await vi.waitFor(async () => {
        expect(
          (await activityFor(a, blank.id)).find(
            (event) => event.action === 'ingestion.failed.permanent',
          ),
        ).toMatchObject({ errorCode: 'NO_EXTRACTABLE_TEXT', hint: expect.stringContaining('OCR') });
      });
    });
  }, 30_000);

  test('retries transient failures and the API can requeue an exhausted job', async () => {
    const a = await tenant();
    const row = await submit(a);
    const states: string[] = [];
    const attempts = vi.fn<EmbeddingProvider['embed']>().mockImplementation(async (texts) => {
      states.push((await getDocument(fixture.db, a.workspaceId, row.id))?.status ?? 'missing');
      if (states.length <= 2) throw new Error('Temporary provider error');
      return fake.embed(texts);
    });
    await withWorker(
      async () => {
        expect((await waitForJob(row.id, 'completed')).attemptsMade).toBe(3);
        expect(states).toEqual(['embedding', 'embedding', 'embedding']);
        expect(await getDocument(fixture.db, a.workspaceId, row.id)).toMatchObject({
          status: 'indexed',
          attempts: 3,
        });
      },
      { model: fake.model, dimensions: fake.dimensions, embed: attempts },
    );

    const b = await tenant();
    const doomed = await submit(b);
    const pendingStates: string[] = [];
    await withWorker(
      async () => {
        const completed = await waitForJob(doomed.id, 'failed');
        expect(completed.attemptsMade).toBe(3);
        expect(completed.failedReason).toBe(failure);
        expect(pendingStates).toEqual(['embedding', 'embedding', 'embedding']);
        expect(await getDocument(fixture.db, b.workspaceId, doomed.id)).toMatchObject({
          status: 'failed',
          errorMessage: failure,
          attempts: 3,
        });
      },
      {
        model: fake.model,
        dimensions: fake.dimensions,
        embed: async () => {
          pendingStates.push(
            (await getDocument(fixture.db, b.workspaceId, doomed.id))?.status ?? 'missing',
          );
          throw new Error('Private upstream detail');
        },
      },
    );
    const retry = await app.inject({
      method: 'POST',
      url: `${b.base}/${doomed.id}/retry`,
      headers: { authorization: b.authorization },
    });
    expect(retry.statusCode).toBe(200);
    await withWorker(async () => {
      await waitForJob(doomed.id, 'completed');
      expect(await getDocument(fixture.db, b.workspaceId, doomed.id)).toMatchObject({
        status: 'indexed',
        errorMessage: null,
      });
    });
    expect(logLines.join('')).not.toContain('Private upstream detail');
  }, 40_000);

  test('discards a deleted document mid-flight and waits for active work during shutdown', async () => {
    for (const deleted of [true, false]) {
      const a = await tenant();
      const row = await submit(a);
      let entered = false;
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await withWorker(
        async (runner) => {
          try {
            await vi.waitFor(() => expect(entered).toBe(true), { timeout: 10_000 });
            if (deleted) {
              const response = await app.inject({
                method: 'DELETE',
                url: `${a.base}/${row.id}`,
                headers: { authorization: a.authorization },
              });
              expect(response.statusCode).toBe(204);
            }
            const stopped = runner.close();
            if (!deleted)
              expect(await getDocument(fixture.db, a.workspaceId, row.id)).toMatchObject({
                status: 'embedding',
              });
            release();
            expect(await stopped).toBe(true);
            await waitForJob(row.id, 'completed');
            const output = await searchChunksByKeyword(fixture.db, a.workspaceId, 'handbook', 10);
            expect(output).toHaveLength(deleted ? 0 : 1);
            if (deleted)
              expect(await getDocument(fixture.db, a.workspaceId, row.id)).toBeUndefined();
            else
              expect(await getDocument(fixture.db, a.workspaceId, row.id)).toMatchObject({
                status: 'indexed',
              });
          } finally {
            release();
          }
        },
        {
          model: fake.model,
          dimensions: fake.dimensions,
          embed: async (texts) => {
            entered = true;
            await gate;
            return fake.embed(texts);
          },
        },
      );
    }
  }, 30_000);
});
