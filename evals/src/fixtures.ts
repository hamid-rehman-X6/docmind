import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import {
  beginDocumentIngestion,
  createDocument,
  createUserWithWorkspace,
  finishDocumentIngestion,
  getDocument,
  queueDocument,
  updateDocumentStatus,
  withLockedDocument,
  type Database,
} from '@docmind/db';
import { parse, processDocument, type EmbeddingProvider } from '@docmind/rag';

const types: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
};
const hash = (input: string | Uint8Array) => createHash('sha256').update(input).digest('hex');
type Fixture = { filename: string; bytes: Buffer; mimeType: string; digest: string };
export async function loadFixtures(root: string, prefix = ''): Promise<Fixture[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: Fixture[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(root, entry.name),
      filename = prefix + entry.name;
    if (entry.isDirectory()) files.push(...(await loadFixtures(path, filename + '/')));
    else {
      if (entry.name.toLowerCase() === 'readme.md') continue;
      const mimeType = types[extname(entry.name).toLowerCase()];
      if (!mimeType || !entry.isFile()) continue;
      const bytes = await readFile(path);
      files.push({ filename, bytes, mimeType, digest: hash(bytes) });
    }
  }
  return files;
}
// Retrieval tie-breaks use chunk IDs. Derive them from the fixture identity in this disposable database.
function stableId(seed: string) {
  const h = hash(seed);
  return (
    h.slice(0, 8) +
    '-' +
    h.slice(8, 12) +
    '-4' +
    h.slice(13, 16) +
    '-8' +
    h.slice(17, 20) +
    '-' +
    h.slice(20, 32)
  );
}
export async function ingestFixtures(
  db: Database,
  fixtures: Fixture[],
  embeddings: EmbeddingProvider,
  price: number,
) {
  const slug = 'eval-' + randomUUID();
  const { workspace, user } = await createUserWithWorkspace(db, {
    workspace: { slug, name: 'Disposable DocMind evaluation', monthlyTokenQuota: 2_000_000_000 },
    user: { email: slug + '@example.test', name: 'Evaluation runner', passwordHash: 'disabled' },
  });
  const workspaceId = workspace.id;
  let tokens = 0,
    cost = 0;
  for (const fixture of fixtures) {
    const doc = await createDocument(db, workspaceId, {
      uploadedBy: user.id,
      filename: fixture.filename,
      mimeType: fixture.mimeType,
      sizeBytes: fixture.bytes.length,
      contentHash: fixture.digest,
      s3Key: 'local-eval/' + fixture.digest,
    });
    await withLockedDocument(db, workspaceId, doc.id, (tx) =>
      queueDocument(tx, workspaceId, doc.id, 0),
    );
    try {
      await processDocument(
        { workspaceId, documentId: doc.id },
        {
          db: {
            get: (...args) => getDocument(db, ...args),
            begin: (...args) => beginDocumentIngestion(db, ...args),
            update: (...args) => updateDocumentStatus(db, ...args),
            quota: async () => ({ quota: 2_000_000_000, used: tokens }),
            finish: async (tenant, document, input) => {
              const result = await finishDocumentIngestion(db, tenant, document, input, {
                recordUsage: false,
                idForChunk: (index) =>
                  stableId(fixture.filename + '\0' + fixture.digest + '\0' + index),
              });
              if (result === 'indexed') {
                tokens += input.usage.tokensIn;
                cost += Number(input.usage.costUsd);
              }
              return result;
            },
          },
          storage: { download: async () => fixture.bytes },
          parsers: {
            parse: (bytes, mime, signal) =>
              parse(
                bytes,
                mime,
                { maxPages: 500, maxCharacters: 1_000_000, timeoutMs: 30_000 },
                signal,
              ),
          },
          embeddings,
          logger: { info() {}, warn() {} },
          clock: { now: () => new Date() },
          config: {
            maxBytes: 25 * 1024 ** 2,
            maxChunks: 1000,
            batchSize: 64,
            pricePerMillionTokens: price,
          },
          isFinalAttempt: true,
          progress: async () => {},
        },
      );
    } catch {
      throw new Error(
        'An evaluation document failed ingestion. Check supported formats and fixture limits.',
      );
    }
    if ((await getDocument(db, workspaceId, doc.id))?.status !== 'indexed')
      throw new Error('Evaluation fixture was not indexed.');
  }
  return { workspaceId, tokens, cost };
}
