import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import {
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createDocument, getDocument, updateDocumentStatus, type Database } from '@docmind/db';
import { createTestDatabase, getOptionalDatabaseUrl } from '@docmind/db/testing';
import { QUEUE_NAMES, type IngestionJob } from '@docmind/shared';
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app.ts';
import { readConfig } from '../src/config.ts';
import { cleanupStaleUploads } from '../src/modules/documents/cleanup.ts';
import { createDocumentService } from '../src/modules/documents/service.ts';
import { createStorage, uploadDeleteGraceMs } from '../src/modules/storage/s3.ts';

const databaseUrl = getOptionalDatabaseUrl();
const file = 'sample';
const password = randomBytes(20).toString('hex');
const uploadResponse = z.object({
  documentId: z.uuid(),
  uploadUrl: z.url(),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.iso.datetime(),
});
type Upload = z.infer<typeof uploadResponse>;
type Method = 'GET' | 'POST' | 'DELETE';
let app: ReturnType<typeof buildApp>;
let database: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let db: Database;
let s3: S3Client | undefined;
let storage: ReturnType<typeof createStorage>;
let queue: Queue<IngestionJob> | undefined;
let queueOptions: { prefix: string; connection: { url: string } };
let config: ReturnType<typeof readConfig>;
let bucket: string;
let address = 1;

function send(method: Method, url: string, token?: string, payload?: Record<string, unknown>) {
  return app.inject({
    method,
    url,
    payload,
    remoteAddress: `127.0.1.${address++}`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

async function register(name = 'Test User') {
  const email = `${randomUUID()}@example.test`;
  const registration = await send('POST', '/auth/register', undefined, {
    email,
    password,
    name,
    workspaceName: 'Uploads',
  });
  expect(registration.statusCode).toBe(201);
  const result = z
    .object({ user: z.object({ id: z.uuid() }), workspace: z.object({ id: z.uuid() }) })
    .parse(registration.json());
  const login = await send('POST', '/auth/login', undefined, { email, password });
  expect(login.statusCode).toBe(200);
  const { accessToken: token } = z.object({ accessToken: z.string() }).parse(login.json());
  return {
    token,
    email,
    userId: result.user.id,
    workspaceId: result.workspace.id,
    path: `/workspaces/${result.workspace.id}/documents`,
  };
}

type Account = Awaited<ReturnType<typeof register>>;

function uploadBody(data = file, filename = 'sample.txt') {
  return {
    filename,
    sizeBytes: Buffer.byteLength(data),
    mimeType: 'text/plain',
    sha256: createHash('sha256').update(data).digest('hex'),
  };
}

async function reserve(account: Account, data = file, filename?: string) {
  const response = await send(
    'POST',
    `${account.path}/upload-url`,
    account.token,
    uploadBody(data, filename),
  );
  expect(response.statusCode).toBe(201);
  const result = uploadResponse.safeParse(response.json());
  if (!result.success) throw new Error('Unexpected upload reservation response.');
  return result.data;
}

function put(upload: Upload, body = file, headers = upload.headers) {
  return fetch(upload.uploadUrl, { method: 'PUT', body, headers });
}

function complete(account: Account, upload: Upload) {
  return send('POST', `${account.path}/${upload.documentId}/complete`, account.token);
}

async function fixture(account: Account, upload: Upload) {
  const row = await getDocument(db, account.workspaceId, upload.documentId);
  if (!row) throw new Error('Expected a document fixture.');
  return row;
}

describe.skipIf(!databaseUrl)('direct document uploads', () => {
  beforeAll(async () => {
    if (!databaseUrl) throw new Error('Expected a PostgreSQL URL.');
    database = await createTestDatabase(databaseUrl);
    db = database.db;
    bucket = `docmind-integration-${randomUUID()}`;
    const testEnv = {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: database.url,
      JWT_SECRET: randomBytes(32).toString('hex'),
      S3_BUCKET: bucket,
      QUEUE_PREFIX: bucket,
      UPLOAD_MAX_BYTES: '32',
      WORKSPACE_MAX_DOCUMENTS: '2',
      WORKSPACE_MAX_STORAGE_BYTES: '12',
    };
    config = readConfig(testEnv);
    // Use the local MinIO service and never create or delete a bucket on an AWS account in tests.
    if (
      !config.S3_ENDPOINT ||
      !['127.0.0.1', 'localhost'].includes(new URL(config.S3_ENDPOINT).hostname)
    )
      throw new Error('Upload tests require a local MinIO endpoint.');

    storage = createStorage(config);
    s3 = new S3Client({
      endpoint: config.S3_ENDPOINT,
      region: config.S3_REGION,
      forcePathStyle: config.S3_FORCE_PATH_STYLE,
      credentials:
        config.S3_ACCESS_KEY && config.S3_SECRET_KEY
          ? { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY }
          : undefined,
    });
    queueOptions = { prefix: config.QUEUE_PREFIX, connection: { url: config.REDIS_URL } };
    queue = new Queue(QUEUE_NAMES.ingestion, queueOptions);
    app = buildApp({
      env: testEnv,
      logStream: new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      }),
    });
    await app.ready();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    try {
      await queue?.obliterate();
      if (s3 && bucket && storage) {
        await storage.ensureBucket();
        const { Contents = [] } = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
        if (Contents.length)
          await s3.send(
            new DeleteObjectsCommand({
              Bucket: bucket,
              Delete: { Objects: Contents.map(({ Key }) => ({ Key })) },
            }),
          );
        await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
      }
    } finally {
      await queue?.close();
      s3?.destroy();
      storage?.close();
      await database?.dispose();
    }
  }, 30_000);

  test('signs a constrained MinIO PUT and queues it once, even with concurrent completion', async () => {
    const owner = await register();
    const upload = await reserve(owner, file, '../../etc/passwd');
    const key = (await fixture(owner, upload)).s3Key;
    expect(key).toBe(`workspaces/${owner.workspaceId}/documents/${upload.documentId}/passwd`);
    const signedHeaders = new URL(upload.uploadUrl).searchParams
      .get('X-Amz-SignedHeaders')
      ?.split(';');
    expect(signedHeaders).toEqual(
      expect.arrayContaining([
        'content-length',
        'content-type',
        'if-none-match',
        'x-amz-checksum-sha256',
      ]),
    );
    const preflight = await fetch(upload.uploadUrl, {
      method: 'OPTIONS',
      headers: {
        origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
        'access-control-request-method': 'PUT',
        'access-control-request-headers': 'content-type,if-none-match,x-amz-checksum-sha256',
      },
    });
    expect(preflight.headers.get('access-control-allow-origin')).toBe(
      process.env.CORS_ORIGIN || 'http://localhost:3000',
    );
    const incorrectType = await put(upload, file, {
      ...upload.headers,
      'content-type': 'application/pdf',
    });
    expect(incorrectType.status).toBe(403);
    const incorrectLength = await put(upload, 'smaller', {
      ...upload.headers,
      'content-length': '7',
    });
    expect(incorrectLength.status).toBe(403);
    expect((await put(upload)).status).toBe(200);
    expect((await put(upload)).status).toBe(412);
    const requests = await Promise.all([complete(owner, upload), complete(owner, upload)]);
    for (const result of requests) {
      expect(result.statusCode).toBe(200);
      expect(result.json()).toMatchObject({ id: upload.documentId, status: 'queued' });
    }

    const job = await queue?.getJob(upload.documentId);
    expect(job?.data).toEqual({
      documentId: upload.documentId,
      workspaceId: owner.workspaceId,
      requestId: expect.any(String),
    });
    expect(requests.map((result) => result.headers['x-request-id'])).toContain(job?.data.requestId);
    const matching = (
      await queue?.getJobs(['waiting', 'delayed', 'failed', 'active', 'completed'])
    )?.filter(({ data }) => data.documentId === upload.documentId);
    expect(matching).toHaveLength(1);
    if (!job) throw new Error('Expected an ingestion job.');
    await job.remove();
    expect((await complete(owner, upload)).statusCode).toBe(200);
    expect(await queue?.getJob(upload.documentId)).toBeUndefined();

    const download = await send(
      'GET',
      `${owner.path}/${upload.documentId}/download-url`,
      owner.token,
    );
    expect(download.statusCode).toBe(200);
    const url = z
      .object({ downloadUrl: z.url(), expiresIn: z.literal(300) })
      .parse(download.json()).downloadUrl;
    expect(await (await fetch(url)).text()).toBe(file);
  });

  test('rejects missing files, mismatched size, and expired reservations without enqueueing', async () => {
    const owner = await register();
    const upload = await reserve(owner);
    const missing = await complete(owner, upload);
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ error: { message: 'The file has not been uploaded.' } });
    const document = await fixture(owner, upload);
    await s3?.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: document.s3Key,
        Body: 'a',
        ContentType: 'text/plain',
      }),
    );
    const mismatch = await complete(owner, upload);
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json()).toMatchObject({
      error: { message: 'Uploaded file size does not match.' },
    });
    expect(await queue?.getJob(upload.documentId)).toBeUndefined();
    const expired = await seedReservation(owner, new Date(Date.now() - 60_000));
    const result = await send('POST', `${owner.path}/${expired.id}/complete`, owner.token);
    expect(result.statusCode).toBe(400);
    expect(result.json()).toMatchObject({ error: { message: 'The upload URL has expired.' } });
  });

  test('validates upload metadata, enforces both quotas, and scopes duplication to the workspace', async () => {
    const owner = await register();
    const other = await register();
    const request = (body: Record<string, unknown>) =>
      send('POST', `${owner.path}/upload-url`, owner.token, body);
    expect(
      (await request({ ...uploadBody(), mimeType: 'application/x-msdownload' })).statusCode,
    ).toBe(400);
    expect((await request({ ...uploadBody(), sha256: 'bad' })).statusCode).toBe(400);
    expect((await request({ ...uploadBody(), s3Key: 'foreign-key' })).statusCode).toBe(400);
    expect((await request({ ...uploadBody(), sizeBytes: 33 })).statusCode).toBe(413);
    const first = await reserve(owner);
    const duplicate = await request(uploadBody());
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({
      error: { code: 'DUPLICATE_DOCUMENT', documentId: first.documentId },
    });
    expect(duplicate.json()).not.toHaveProperty('uploadUrl');
    expect((await request(uploadBody('1234567'))).json()).toMatchObject({
      error: { code: 'STORAGE_QUOTA_EXCEEDED' },
    });
    const parallel = await Promise.all([
      request(uploadBody('second')),
      request(uploadBody('third')),
    ]);
    expect(parallel.map(({ statusCode }) => statusCode).sort()).toEqual([201, 402]);
    expect((await reserve(other)).documentId).not.toBe(first.documentId);
    const page = await send(
      'GET',
      `${owner.path}?status=pending_upload&page=1&limit=1`,
      owner.token,
    );
    expect(page.json()).toMatchObject({ page: 1, limit: 1, hasMore: true });
    expect(page.json().documents).toHaveLength(1);
  });

  test('enforces tenant isolation and member/admin access for every document operation', async () => {
    const owner = await register('Workspace Owner');
    const visitor = await register('Document Contributor');
    const admin = await register();
    const upload = await reserve(owner);
    const path = `${owner.path}/${upload.documentId}`;
    for (const result of await Promise.all([
      send('GET', owner.path, visitor.token),
      send('GET', path, visitor.token),
      send('GET', `${path}/download-url`, visitor.token),
      send('POST', `${path}/retry`, visitor.token),
      send('DELETE', path, visitor.token),
      send('POST', `${path}/complete`, visitor.token),
      send('GET', `${visitor.path}/${upload.documentId}`, visitor.token),
    ]))
      expect(result.statusCode).toBe(404);
    for (const [account, role] of [
      [visitor, 'member'],
      [admin, 'admin'],
    ] as const) {
      expect(
        (
          await send('POST', `/workspaces/${owner.workspaceId}/members`, owner.token, {
            email: account.email,
            role,
          })
        ).statusCode,
      ).toBe(201);
    }
    const memberUpload = await reserve({ ...owner, token: visitor.token }, 'second');
    const list = await send('GET', owner.path, visitor.token);
    expect(list.statusCode).toBe(200);
    expect(list.json().documents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: upload.documentId, uploadedByName: 'Workspace Owner' }),
        expect.objectContaining({
          id: memberUpload.documentId,
          uploadedByName: 'Document Contributor',
        }),
      ]),
    );
    const memberDocument = await send(
      'GET',
      `${owner.path}/${memberUpload.documentId}`,
      owner.token,
    );
    expect(memberDocument.statusCode).toBe(200);
    expect(memberDocument.json()).toMatchObject({ uploadedByName: 'Document Contributor' });
    expect((await send('POST', `${path}/retry`, visitor.token)).statusCode).toBe(403);
    expect((await send('DELETE', path, visitor.token)).statusCode).toBe(403);
    expect((await send('POST', `${path}/retry`, admin.token)).statusCode).toBe(409);
    expect((await put(upload)).status).toBe(200);
    expect((await complete(owner, upload)).statusCode).toBe(200);
    await updateDocumentStatus(db, owner.workspaceId, upload.documentId, 'failed', 'Test failure');
    const existing = await queue?.getJob(upload.documentId);
    // Move this fixture to the failed set on the isolated test queue.
    const worker = new Worker(QUEUE_NAMES.ingestion, null, { ...queueOptions, autorun: false });
    try {
      if (!existing) throw new Error('Expected an ingestion job to retry.');
      const job = await worker.getNextJob('test-lock', { block: false });
      expect(job?.id).toBe(upload.documentId);
      await job?.moveToFailed(new UnrecoverableError('Test failure'), 'test-lock', false);
      expect(await existing.getState()).toBe('failed');
    } finally {
      await worker.close();
    }
    const retried = await send('POST', `${path}/retry`, admin.token);
    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toMatchObject({ status: 'queued', attempts: 1, errorMessage: null });
    expect(await (await queue?.getJob(upload.documentId))?.getState()).toBe('waiting');
    const key = (await fixture(owner, upload)).s3Key;
    expect((await send('DELETE', path, admin.token)).statusCode).toBe(204);
    expect(await storage.headObject(key)).toBeUndefined();
    expect(await getDocument(db, owner.workspaceId, upload.documentId)).toBeUndefined();
    expect(
      (await send('GET', `${owner.path}/${memberUpload.documentId}`, owner.token)).statusCode,
    ).toBe(200);
  }, 15_000);

  test('cleans expired pending uploads only and can be safely repeated', async () => {
    const owner = await register();
    const expired = await seedReservation(owner, new Date(Date.now() - 60_000));
    const live = await reserve(owner);
    const key = (await fixture(owner, live)).s3Key;
    await s3?.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: expired.s3Key,
        Body: 'partial',
        ContentType: 'text/plain',
      }),
    );
    expect((await put(live)).status).toBe(200);
    const first = await cleanupStaleUploads(db, storage);
    expect(first.removed).toBeGreaterThanOrEqual(1);
    expect(first.failed).toBe(0);
    expect(await getDocument(db, owner.workspaceId, expired.id)).toBeUndefined();
    expect(await storage.headObject(expired.s3Key)).toBeUndefined();
    expect(await storage.headObject(key)).toBeDefined();
    expect(await getDocument(db, owner.workspaceId, live.documentId)).toMatchObject({
      status: 'pending_upload',
    });
    expect(await cleanupStaleUploads(db, storage)).toEqual({ removed: 0, rechecked: 0, failed: 0 });
  });

  test('retains a queue retry point when Redis fails and retains the row when S3 deletion fails', async () => {
    const owner = await register();
    const upload = await reserve(owner);
    expect((await put(upload)).status).toBe(200);
    const unavailableQueue = {
      close: async () => {},
      enqueueIngestion: async () => {
        throw new Error('Fixture queue outage');
      },
    };
    const unavailableStorage = {
      ...storage,
      deleteObject: async () => {
        throw new Error('Fixture storage outage');
      },
    };
    const service = createDocumentService(db, unavailableStorage, unavailableQueue, config);
    await expect(service.complete(owner.workspaceId, upload.documentId)).rejects.toMatchObject({
      code: 'QUEUE_UNAVAILABLE',
    });
    expect(await fixture(owner, upload)).toMatchObject({
      status: 'queued',
      ingestionEnqueuedAt: null,
    });
    expect((await complete(owner, upload)).statusCode).toBe(200);
    expect((await queue?.getJob(upload.documentId))?.id).toBe(upload.documentId);
    await expect(service.remove(owner.workspaceId, upload.documentId)).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
    });
    const { s3Key } = await fixture(owner, upload);
    expect(await storage.headObject(s3Key)).toBeDefined();
  });

  test('rechecks a deletion after an outstanding signed URL can no longer create the object', async () => {
    const owner = await register();
    const upload = await reserve(owner);
    expect((await put(upload)).status).toBe(200);
    const { s3Key } = await fixture(owner, upload);
    expect(
      (await send('DELETE', `${owner.path}/${upload.documentId}`, owner.token)).statusCode,
    ).toBe(204);
    expect(await storage.headObject(s3Key)).toBeUndefined();
    // A PUT accepted before expiry can finish after DELETE. The maintenance pass must remove it.
    expect((await put(upload)).status).toBe(200);
    await cleanupStaleUploads(
      db,
      storage,
      new Date(Date.parse(upload.expiresAt) + uploadDeleteGraceMs + 1000),
    );
    expect(await storage.headObject(s3Key)).toBeUndefined();
  });
});

async function seedReservation(owner: Account, uploadExpiresAt: Date) {
  const { sha256, sizeBytes, mimeType, filename } = uploadBody(randomUUID().slice(0, 6));
  return createDocument(db, owner.workspaceId, {
    uploadedBy: owner.userId,
    contentHash: sha256,
    sizeBytes,
    mimeType,
    filename,
    uploadExpiresAt,
    s3Key: `workspaces/${owner.workspaceId}/documents/${randomUUID()}/expired.txt`,
  });
}
