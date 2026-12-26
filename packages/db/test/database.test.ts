import { createHash, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  addMessage,
  chunks,
  conversations,
  createConversation,
  createDocument,
  createRefreshToken,
  createUserWithWorkspace,
  documents,
  embeddingDimensions,
  findDocumentByHash,
  getDocument,
  getMembership,
  getMonthlyTokenUsage,
  listDocuments,
  listMessages,
  listStalePendingUploads,
  memberships,
  messages,
  recordUsage,
  refreshTokens,
  replaceDocumentChunks,
  searchChunksByKeyword,
  searchChunksByVector,
  rotateRefreshToken,
  updateDocumentStatus,
  usageLogs,
  users,
  workspaces,
  type Database,
  type DocumentChunkInput,
} from '../src/index.ts';
import { createTestDatabase, getOptionalDatabaseUrl } from '../src/testing.ts';

const databaseUrl = getOptionalDatabaseUrl();
const workspaceTables = [memberships, documents, chunks, conversations, messages, usageLogs];
const usageInput = {
  operation: 'chat',
  model: 'test-model',
  tokensIn: 12,
  tokensOut: 8,
  costUsd: '0.001',
  latencyMs: 10,
} as const;

let db: Database;
let testDatabase: Awaited<ReturnType<typeof createTestDatabase>> | undefined;

function createTenant() {
  const slug = `test-${randomUUID()}`;
  return createUserWithWorkspace(db, {
    user: {
      email: `${slug.toUpperCase()}@example.test`,
      name: 'Test Owner',
      passwordHash: randomUUID(),
    },
    workspace: { slug, name: 'Test Workspace' },
  });
}

function upload(workspaceId: string, uploadedBy: string, file = 'handbook') {
  return createDocument(db, workspaceId, {
    uploadedBy,
    filename: `${file}.txt`,
    mimeType: 'text/plain',
    sizeBytes: Buffer.byteLength(file),
    s3Key: `${workspaceId}/${file}.txt`,
    contentHash: createHash('sha256').update(file).digest('hex'),
  });
}

function chunkAt(chunkIndex = 0): DocumentChunkInput {
  return {
    chunkIndex,
    content: 'The quarterly reporting guide contains an onboarding checklist.',
    embedding: Array.from({ length: embeddingDimensions }, (_, index) => Number(index === 0)),
    tokenCount: 10,
    pageNumber: 1,
  };
}

async function createConversationFor(workspaceId: string, userId: string) {
  const conversation = await createConversation(db, workspaceId, {
    userId,
    title: 'Document chat',
  });
  const message = await addMessage(db, workspaceId, conversation.id, {
    role: 'user',
    content: 'What is in the guide?',
  });
  return { conversation, message };
}

describe.skipIf(databaseUrl === undefined)('database integration', () => {
  beforeAll(async () => {
    if (!databaseUrl) throw new Error('Expected a PostgreSQL URL.');
    testDatabase = await createTestDatabase(databaseUrl);
    db = testDatabase.db;
  }, 30_000);

  afterAll(async () => {
    await testDatabase?.dispose();
  }, 30_000);

  test('stores refresh digests and serializes rotation with old-token reuse', async () => {
    const { user } = await createTenant();
    const makeToken = () => ({
      tokenHash: createHash('sha256').update(randomUUID()).digest('hex'),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const original = makeToken();
    const first = makeToken();
    const second = makeToken();

    await expect(createRefreshToken(db, user.id, original)).resolves.toBe(true);
    const rotations = await Promise.all([
      rotateRefreshToken(db, original.tokenHash, first),
      rotateRefreshToken(db, original.tokenHash, second),
    ]);
    expect(rotations.map(({ status }) => status).sort()).toEqual(['reused', 'rotated']);
    const sessions = await db.select().from(refreshTokens).where(eq(refreshTokens.userId, user.id));
    const replacement = sessions.find((token) => token.tokenHash !== original.tokenHash);
    expect(sessions).toHaveLength(2);
    expect(sessions.find((token) => token.tokenHash === original.tokenHash)?.replacedBy).toBe(
      replacement?.id,
    );
    expect(sessions.every((token) => token.revokedAt instanceof Date)).toBe(true);
  });

  test('migrates an empty database with vector and the requested indexes', async () => {
    const extensions = await db.execute<{ extname: string }>(
      sql`select extname from pg_extension where extname = 'vector'`,
    );
    expect(extensions).toEqual([{ extname: 'vector' }]);

    const indexes = await db.execute<{ indexname: string; indexdef: string }>(
      sql`select indexname, indexdef from pg_indexes where schemaname = 'public'`,
    );
    expect(indexes.map(({ indexname }) => indexname)).toEqual(
      expect.arrayContaining([
        'chunks_embedding_hnsw_idx',
        'chunks_search_vector_gin_idx',
        'chunks_workspace_document_idx',
        'documents_workspace_status_idx',
        'documents_workspace_created_at_idx',
        'messages_conversation_created_at_idx',
        'usage_logs_workspace_created_at_idx',
        'memberships_workspace_idx',
      ]),
    );
    expect(
      indexes.find(({ indexname }) => indexname === 'chunks_embedding_hnsw_idx')?.indexdef,
    ).toContain('USING hnsw (embedding vector_cosine_ops)');
    expect(
      indexes.find(({ indexname }) => indexname === 'chunks_search_vector_gin_idx')?.indexdef,
    ).toContain('USING gin (search_vector)');
  });

  test('finds hashes within a workspace and lists only expired pending reservations', async () => {
    const tenant = await createTenant();
    const other = await createTenant();
    const { id: workspaceId } = tenant.workspace;
    const expiredAt = new Date(Date.now() - 60_000);
    const inputs = {
      uploadedBy: tenant.user.id,
      filename: 'sample.txt',
      mimeType: 'text/plain',
      sizeBytes: 4,
    };
    const insert = (name: string, uploadExpiresAt: Date) =>
      createDocument(db, workspaceId, {
        ...inputs,
        uploadExpiresAt,
        s3Key: `${workspaceId}/${name}`,
        contentHash: createHash('sha256').update(name).digest('hex'),
      });
    const expired = await insert('expired', expiredAt);
    const live = await insert('live', new Date(Date.now() + 60_000));
    const queued = await insert('queued', expiredAt);
    await updateDocumentStatus(db, workspaceId, queued.id, 'queued');
    expect(expired.status).toBe('pending_upload');
    await expect(findDocumentByHash(db, workspaceId, expired.contentHash)).resolves.toMatchObject({
      id: expired.id,
    });
    await expect(
      findDocumentByHash(db, other.workspace.id, expired.contentHash),
    ).resolves.toBeUndefined();
    const stale = await listStalePendingUploads(db, new Date());
    expect(stale).toContainEqual({ id: expired.id, workspaceId });
    expect(stale.map(({ id }) => id)).not.toContain(live.id);
    expect(stale.map(({ id }) => id)).not.toContain(queued.id);
  });

  test('creates the owner membership and keeps tenant document reads and writes scoped', async () => {
    const a = await createTenant();
    const b = await createTenant();
    const aDocument = await upload(a.workspace.id, a.user.id);
    const bDocument = await upload(b.workspace.id, b.user.id);

    expect(a.user.email).toBe(a.user.email.toLowerCase());
    expect(a.workspace).toMatchObject({ plan: 'free', monthlyTokenQuota: 100_000 });
    expect(aDocument.status).toBe('pending_upload');
    await expect(getMembership(db, a.user.id, a.workspace.id)).resolves.toMatchObject({
      role: 'owner',
    });
    await expect(getMembership(db, b.user.id, a.workspace.id)).resolves.toBeUndefined();
    await expect(getDocument(db, a.workspace.id, bDocument.id)).resolves.toBeUndefined();
    await expect(listDocuments(db, a.workspace.id, { limit: 10 })).resolves.toEqual([
      { ...aDocument, uploadedByName: a.user.name },
    ]);
    await expect(
      updateDocumentStatus(db, a.workspace.id, aDocument.id, 'failed', 'Test failure'),
    ).resolves.toMatchObject({ status: 'failed', errorMessage: 'Test failure' });
    await expect(
      updateDocumentStatus(db, a.workspace.id, bDocument.id, 'failed'),
    ).resolves.toBeUndefined();
    await expect(
      replaceDocumentChunks(db, a.workspace.id, bDocument.id, [chunkAt()]),
    ).rejects.toThrow('Document not found in the workspace.');
    await expect(getDocument(db, b.workspace.id, bDocument.id)).resolves.toMatchObject({
      status: 'pending_upload',
    });
  });

  test('rejects duplicate uploads within a workspace and accepts them across workspaces', async () => {
    const a = await createTenant();
    const b = await createTenant();
    const first = await upload(a.workspace.id, a.user.id);

    await expect(upload(a.workspace.id, a.user.id)).rejects.toMatchObject({
      cause: { code: '23505', constraint_name: 'documents_workspace_content_hash_key' },
    });
    await expect(upload(b.workspace.id, b.user.id)).resolves.toMatchObject({
      contentHash: first.contentHash,
    });
  });

  test('replaces chunks idempotently and restores the prior rows when an insert fails', async () => {
    const tenant = await createTenant();
    const { id: workspaceId } = tenant.workspace;
    const document = await upload(workspaceId, tenant.user.id);
    const rows = [chunkAt(0), chunkAt(1)];

    await expect(replaceDocumentChunks(db, workspaceId, document.id, rows)).resolves.toBe(2);
    await expect(replaceDocumentChunks(db, workspaceId, document.id, rows)).resolves.toBe(2);
    await updateDocumentStatus(db, workspaceId, document.id, 'indexed', null);
    const before = await searchChunksByKeyword(db, workspaceId, 'onboarding', 10);
    expect(before).toHaveLength(2);

    await expect(
      replaceDocumentChunks(db, workspaceId, document.id, [chunkAt(), chunkAt()]),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
    await expect(searchChunksByKeyword(db, workspaceId, 'onboarding', 10)).resolves.toEqual(before);
    await expect(replaceDocumentChunks(db, workspaceId, document.id, [])).resolves.toBe(0);
    await expect(searchChunksByKeyword(db, workspaceId, 'onboarding', 10)).resolves.toEqual([]);
  });

  test('runs vector and keyword searches only within the provided workspace', async () => {
    const a = await createTenant();
    const b = await createTenant();
    const aDocument = await upload(a.workspace.id, a.user.id);
    const bDocument = await upload(b.workspace.id, b.user.id);
    const row = chunkAt();
    await replaceDocumentChunks(db, a.workspace.id, aDocument.id, [row]);
    await replaceDocumentChunks(db, b.workspace.id, bDocument.id, [row]);
    expect(await searchChunksByKeyword(db, a.workspace.id, 'onboarding', 10)).toEqual([]);
    expect(await searchChunksByVector(db, a.workspace.id, row.embedding, 10)).toEqual([]);
    await updateDocumentStatus(db, a.workspace.id, aDocument.id, 'indexed', null);
    await updateDocumentStatus(db, b.workspace.id, bDocument.id, 'indexed', null);
    expect(
      await searchChunksByKeyword(db, a.workspace.id, 'onboarding', 10, [bDocument.id]),
    ).toEqual([]);
    expect(
      await searchChunksByVector(db, a.workspace.id, row.embedding, 10, [bDocument.id]),
    ).toEqual([]);

    await expect(
      searchChunksByVector(db, a.workspace.id, row.embedding, 10),
    ).resolves.toMatchObject([
      { workspaceId: a.workspace.id, documentId: aDocument.id, distance: 0 },
    ]);
    await expect(
      searchChunksByKeyword(db, a.workspace.id, 'onboarding checklist', 10),
    ).resolves.toMatchObject([{ workspaceId: a.workspace.id, documentId: aDocument.id }]);
    await expect(
      searchChunksByKeyword(db, b.workspace.id, 'onboarding checklist', 10),
    ).resolves.toMatchObject([{ workspaceId: b.workspace.id, documentId: bDocument.id }]);
  });

  test('rejects cross-workspace conversations, messages, citations, and usage', async () => {
    const a = await createTenant();
    const b = await createTenant();
    const aChat = await createConversationFor(a.workspace.id, a.user.id);
    const bChat = await createConversationFor(b.workspace.id, b.user.id);
    const bDocument = await upload(b.workspace.id, b.user.id);
    await replaceDocumentChunks(db, b.workspace.id, bDocument.id, [chunkAt()]);
    await updateDocumentStatus(db, b.workspace.id, bDocument.id, 'indexed', null);
    const [bChunk] = await searchChunksByKeyword(db, b.workspace.id, 'onboarding', 1);
    if (!bChunk) throw new Error('Test chunk was not found.');

    await expect(listMessages(db, a.workspace.id, bChat.conversation.id)).resolves.toEqual([]);
    await expect(
      addMessage(db, a.workspace.id, bChat.conversation.id, { role: 'user', content: 'Test' }),
    ).rejects.toThrow('Conversation not found in the workspace.');
    await expect(
      addMessage(db, a.workspace.id, aChat.conversation.id, {
        role: 'assistant',
        content: 'See the guide.',
        citations: [
          { chunkId: bChunk.id, documentId: bDocument.id, page: 1, snippet: bChunk.content },
        ],
      }),
    ).rejects.toThrow('Citation chunk and document not found in the workspace.');
    await expect(
      recordUsage(db, a.workspace.id, { ...usageInput, conversationId: bChat.conversation.id }),
    ).rejects.toThrow('Conversation not found in the workspace.');

    await recordUsage(db, b.workspace.id, { ...usageInput, conversationId: bChat.conversation.id });
    await expect(getMonthlyTokenUsage(db, a.workspace.id)).resolves.toEqual({
      tokensIn: 0,
      tokensOut: 0,
      totalTokens: 0,
    });
    await expect(getMonthlyTokenUsage(db, b.workspace.id)).resolves.toEqual({
      tokensIn: 12,
      tokensOut: 8,
      totalTokens: 20,
    });
    await expect(listMessages(db, a.workspace.id, aChat.conversation.id)).resolves.toEqual([
      aChat.message,
    ]);
    await expect(listMessages(db, b.workspace.id, bChat.conversation.id)).resolves.toEqual([
      bChat.message,
    ]);
  });

  test('cascades workspace deletion to all owned rows and retains the global user', async () => {
    const a = await createTenant();
    const b = await createTenant();
    const document = await upload(a.workspace.id, a.user.id);
    const { conversation } = await createConversationFor(a.workspace.id, a.user.id);
    await replaceDocumentChunks(db, a.workspace.id, document.id, [chunkAt()]);
    await recordUsage(db, a.workspace.id, {
      ...usageInput,
      userId: a.user.id,
      conversationId: conversation.id,
    });

    const counts = () =>
      Promise.all(
        workspaceTables.map((table) => db.$count(table, eq(table.workspaceId, a.workspace.id))),
      );
    await expect(counts()).resolves.toEqual(workspaceTables.map(() => 1));
    await db.delete(workspaces).where(eq(workspaces.id, a.workspace.id));

    await expect(counts()).resolves.toEqual(workspaceTables.map(() => 0));
    await expect(db.$count(users, eq(users.id, a.user.id))).resolves.toBe(1);
    await expect(getMembership(db, b.user.id, b.workspace.id)).resolves.toMatchObject({
      role: 'owner',
    });
  });

  test('keeps usage when its conversation and nullable user are deleted', async () => {
    const tenant = await createTenant();
    const { conversation } = await createConversationFor(tenant.workspace.id, tenant.user.id);
    const usage = await recordUsage(db, tenant.workspace.id, {
      ...usageInput,
      userId: tenant.user.id,
      conversationId: conversation.id,
    });

    await db.delete(conversations).where(eq(conversations.id, conversation.id));
    await db.delete(users).where(eq(users.id, tenant.user.id));

    const [log] = await db.select().from(usageLogs).where(eq(usageLogs.id, usage.id));
    expect(log).toMatchObject({
      workspaceId: tenant.workspace.id,
      conversationId: null,
      userId: null,
    });
    await expect(listMessages(db, tenant.workspace.id, conversation.id)).resolves.toEqual([]);
  });

  test('rolls back the user and owner membership if workspace creation fails', async () => {
    const tenant = await createTenant();
    const email = `rollback-${randomUUID()}@example.test`;

    await expect(
      createUserWithWorkspace(db, {
        user: { email, name: 'Rollback Test', passwordHash: randomUUID() },
        workspace: { slug: tenant.workspace.slug, name: 'Duplicate Slug' },
      }),
    ).rejects.toMatchObject({ cause: { code: '23505' } });

    await expect(db.$count(users, eq(users.email, email))).resolves.toBe(0);
    await expect(db.$count(workspaces, eq(workspaces.slug, tenant.workspace.slug))).resolves.toBe(
      1,
    );
    await expect(
      db.$count(memberships, eq(memberships.workspaceId, tenant.workspace.id)),
    ).resolves.toBe(1);
  });
});
