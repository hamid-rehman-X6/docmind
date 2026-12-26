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
  filename?: string;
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

export type IngestionUpdate = { filename?: string; attempt: number; elapsedMs: number } & (
  | { kind: 'started' | 'discarded' }
  | { kind: 'parsed'; pages: number; characters: number }
  | { kind: 'chunked'; chunks: number; tokens: number }
  | { kind: 'embedded'; batches: number; tokens: number; costUsd: number }
  | { kind: 'indexed'; chunks: number; tokens: number }
  | {
      kind: 'failure';
      stage: 'download' | 'parsing' | 'chunking' | 'embedding' | 'storage';
      code: string;
      status?: number;
      retry: boolean;
    }
);
type IngestionUpdateData = IngestionUpdate extends infer E
  ? E extends IngestionUpdate
    ? Omit<E, 'filename' | 'attempt' | 'elapsedMs'>
    : never
  : never;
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
  activity?(event: IngestionUpdate): void;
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
  let attempt = 0;
  function activity(event: IngestionUpdateData) {
    deps.activity?.({ ...event, filename, attempt, elapsedMs: duration() });
  }
  const discard = () => {
    logger.info({ stage: 'skipped', durationMs: duration() });
    activity({ kind: 'discarded' });
  };
  const loaded = await db.get(workspaceId, documentId);
  const filename = loaded?.filename;
  attempt = loaded?.attempts ?? 0;
  if (!loaded || !eligible.has(loaded.status)) return discard();
  signal?.throwIfAborted();
  const document = await db.begin(workspaceId, documentId);
  if (!document) return discard();
  attempt = document.attempts;
  activity({ kind: 'started' });
  const stage: { value: Exclude<Stage, 'failed'> | 'download' | 'storage' } = { value: 'download' };
  logger.info({ stage: stage.value, durationMs: duration() });

  async function update(next: Exclude<Stage, 'failed'>, pageCount?: number) {
    signal?.throwIfAborted();
    const row = await db.update(workspaceId, documentId, next, null, { attempt, pageCount });
    if (!row) return false;
    stage.value = next;
    logger.info({ stage: stage.value, durationMs: duration() });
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
    activity({
      kind: 'parsed',
      pages: parsed.pages.length,
      characters: parsed.pages.reduce((sum, page) => sum + page.text.length, 0),
    });
    if (!(await update('chunking', parsed.pages.length))) return discard();
    const chunks: TextChunk[] = [];
    for (const chunk of splitDocument(parsed.pages, config.maxChunks)) {
      chunks.push(chunk);
      // Allow Redis lock renewals and shutdown signals during large documents.
      await setImmediate(undefined, { signal });
    }
    if (!chunks.length) throw new PermanentIngestionError('empty');
    const estimated = chunks.reduce((tokens, chunk) => tokens + chunk.tokenCount, 0);
    activity({ kind: 'chunked', chunks: chunks.length, tokens: estimated });
    const quota = await db.quota(workspaceId, clock.now());
    if (!quota) return discard();
    if (quota.used + estimated > quota.quota) throw new PermanentIngestionError('quota');

    if (!(await update('embedding'))) return discard();
    const { embedded, tokens } = await embedChunks(chunks, deps);
    signal?.throwIfAborted();
    activity({
      kind: 'embedded',
      batches: Math.ceil(chunks.length / config.batchSize),
      tokens,
      costUsd: (tokens * config.pricePerMillionTokens) / 1000000,
    });
    stage.value = 'storage';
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
    if (result === 'indexed') activity({ kind: 'indexed', chunks: chunks.length, tokens });
    else activity({ kind: 'discarded' });
  } catch (error) {
    signal?.throwIfAborted();
    const current = await db.get(workspaceId, documentId);
    if (!current || current.attempts !== attempt || !eligible.has(current.status)) return discard();
    const known =
      error instanceof PermanentIngestionError || error instanceof TransientIngestionError;
    logger.warn({
      stage: stage.value,
      durationMs: duration(),
      code: known ? error.code : 'unexpected',
      upstreamStatus: error instanceof TransientIngestionError ? error.status : undefined,
    });
    activity({
      kind: 'failure',
      stage: stage.value,
      code: known ? error.code : 'INTERNAL_ERROR',
      status: error instanceof TransientIngestionError ? error.status : undefined,
      retry: !(error instanceof PermanentIngestionError) && !deps.isFinalAttempt,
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
