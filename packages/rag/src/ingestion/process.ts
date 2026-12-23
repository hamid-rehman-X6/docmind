import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { splitDocument, type TextChunk } from '../chunking/chunker.ts';
import {
  embeddingDimensions,
  validateEmbeddings,
  type EmbeddingProvider,
} from '../embeddings/provider.ts';
import type { ParsedDocument } from '../parsers/types.ts';
import { PermanentIngestionError, TransientIngestionError } from './errors.ts';

export type DocumentJob = { workspaceId: string; documentId: string };
export type IngestionDocument = {
  status: string;
  attempts: number;
  s3Key: string;
  sizeBytes: number;
  contentHash: string;
  mimeType: string;
  uploadedBy: string;
};
export type EmbeddedChunk = TextChunk & { embedding: number[] };
export type IngestionCompletion = {
  attempt: number;
  chunks: EmbeddedChunk[];
  now: Date;
  usage: {
    userId: string;
    model: string;
    tokensIn: number;
    tokensOut: number;
    costUsd: string;
    latencyMs: number;
  };
};
type Stage = 'parsing' | 'chunking' | 'embedding' | 'failed';
type LogEvent = { stage: string; durationMs: number; code?: string; upstreamStatus?: number };

export type IngestionDependencies = {
  db: {
    get(workspaceId: string, documentId: string): Promise<IngestionDocument | undefined>;
    begin(workspaceId: string, documentId: string): Promise<IngestionDocument | undefined>;
    update(
      workspaceId: string,
      documentId: string,
      stage: Stage,
      error: string | null,
      progress: { attempt: number; pageCount?: number },
    ): Promise<unknown>;
    quota(workspaceId: string, now: Date): Promise<{ quota: number; used: number } | undefined>;
    finish(
      workspaceId: string,
      documentId: string,
      input: IngestionCompletion,
    ): Promise<'indexed' | 'discarded' | 'quota'>;
  };
  storage: { download(key: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> };
  parsers: {
    parse(buffer: Uint8Array, mimeType: string, signal?: AbortSignal): Promise<ParsedDocument>;
  };
  embeddings: EmbeddingProvider;
  logger: { info(event: LogEvent): void; warn(event: LogEvent): void };
  clock: { now(): Date };
  config: { maxBytes: number; maxChunks: number; batchSize: number; pricePerMillionTokens: number };
  isFinalAttempt: boolean;
  signal?: AbortSignal;
  progress(done: number, total: number): Promise<void>;
};

const eligible = new Set(['queued', 'parsing', 'chunking', 'embedding']);
export const genericIngestionFailure = 'Document ingestion failed. Please retry.';

async function embedChunks(chunks: TextChunk[], deps: IngestionDependencies) {
  const embedded: EmbeddedChunk[] = [];
  let tokens = 0;
  if (deps.embeddings.dimensions !== embeddingDimensions)
    throw new PermanentIngestionError('dimensions');
  for (let offset = 0; offset < chunks.length; offset += deps.config.batchSize) {
    deps.signal?.throwIfAborted();
    const batch = chunks.slice(offset, offset + deps.config.batchSize);
    const result = await deps.embeddings.embed(
      batch.map((chunk) => chunk.content),
      deps.signal,
    );
    validateEmbeddings(result, batch.length, embeddingDimensions);
    for (const [index, embedding] of result.vectors.entries()) {
      const chunk = batch[index];
      if (!chunk) throw new PermanentIngestionError('dimensions');
      embedded.push({ ...chunk, embedding });
    }
    tokens += result.totalTokens;
    await deps.progress(embedded.length, chunks.length);
  }
  return { embedded, tokens };
}

export async function processDocument(
  { workspaceId, documentId }: DocumentJob,
  deps: IngestionDependencies,
) {
  const { db, logger, config, clock, signal } = deps;
  const start = clock.now().getTime();
  const duration = () => Math.max(0, clock.now().getTime() - start);
  const discard = () => logger.info({ stage: 'skipped', durationMs: duration() });
  const loaded = await db.get(workspaceId, documentId);
  if (!loaded || !eligible.has(loaded.status)) return discard();
  signal?.throwIfAborted();
  const document = await db.begin(workspaceId, documentId);
  if (!document) return discard();
  const attempt = document.attempts;
  let stage = 'download';
  logger.info({ stage, durationMs: duration() });

  async function update(next: Stage, pageCount?: number) {
    signal?.throwIfAborted();
    const row = await db.update(workspaceId, documentId, next, null, { attempt, pageCount });
    if (!row) return false;
    stage = next;
    logger.info({ stage, durationMs: duration() });
    return true;
  }

  try {
    if (document.sizeBytes > config.maxBytes) throw new PermanentIngestionError('size');
    const file = await deps.storage.download(document.s3Key, config.maxBytes, signal);
    if (file.byteLength > config.maxBytes) throw new PermanentIngestionError('size');
    if (createHash('sha256').update(file).digest('hex') !== document.contentHash)
      throw new PermanentIngestionError('hash');

    if (!(await update('parsing'))) return discard();
    const parsed = await deps.parsers.parse(file, document.mimeType, signal);
    if (!(await update('chunking', parsed.pages.length))) return discard();
    const chunks: TextChunk[] = [];
    for (const chunk of splitDocument(parsed.pages, config.maxChunks)) {
      chunks.push(chunk);
      // Allow Redis lock renewals and shutdown signals during large documents.
      await setImmediate(undefined, { signal });
    }
    if (!chunks.length) throw new PermanentIngestionError('empty');
    const estimated = chunks.reduce((tokens, chunk) => tokens + chunk.tokenCount, 0);
    const quota = await db.quota(workspaceId, clock.now());
    if (!quota) return discard();
    if (quota.used + estimated > quota.quota) throw new PermanentIngestionError('quota');

    if (!(await update('embedding'))) return discard();
    const { embedded, tokens } = await embedChunks(chunks, deps);
    signal?.throwIfAborted();
    const result = await db.finish(workspaceId, documentId, {
      attempt,
      chunks: embedded,
      now: clock.now(),
      usage: {
        userId: document.uploadedBy,
        model: deps.embeddings.model,
        tokensIn: tokens,
        tokensOut: 0,
        costUsd: ((tokens * config.pricePerMillionTokens) / 1_000_000).toFixed(10),
        latencyMs: duration(),
      },
    });
    if (result === 'quota') throw new PermanentIngestionError('quota');
    logger.info({ stage: result, durationMs: duration() });
  } catch (error) {
    signal?.throwIfAborted();
    const current = await db.get(workspaceId, documentId);
    if (!current || current.attempts !== attempt || !eligible.has(current.status)) return discard();
    const known =
      error instanceof PermanentIngestionError || error instanceof TransientIngestionError;
    logger.warn({
      stage,
      durationMs: duration(),
      code: known ? error.code : 'unexpected',
      upstreamStatus: error instanceof TransientIngestionError ? error.status : undefined,
    });
    if (error instanceof PermanentIngestionError || deps.isFinalAttempt) {
      const row = await db.update(
        workspaceId,
        documentId,
        'failed',
        error instanceof PermanentIngestionError ? error.message : genericIngestionFailure,
        { attempt },
      );
      if (!row) return discard();
      logger.info({ stage: 'failed', durationMs: duration() });
    }
    throw error;
  }
}
