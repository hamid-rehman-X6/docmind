import {
  beginDocumentIngestion,
  createDatabase,
  finishDocumentIngestion,
  getDocument,
  getIngestionQuota,
  updateDocumentStatus,
} from '@docmind/db';
import {
  FakeEmbeddingProvider,
  OpenAIEmbeddingProvider,
  PermanentIngestionError,
  genericIngestionFailure,
  parse,
  processDocument,
  type EmbeddingProvider,
} from '@docmind/rag';
import { ingestionJobSchema, QUEUE_NAMES } from '@docmind/shared';
import { UnrecoverableError, Worker } from 'bullmq';
import pino, { type DestinationStream } from 'pino';
import type { WorkerConfig } from './config.ts';
import { createDownloadStorage } from './storage.ts';

type WorkerOptions = { embeddings?: EmbeddingProvider; logStream?: DestinationStream };

export function startIngestionWorker(config: WorkerConfig, options: WorkerOptions = {}) {
  const logger = pino(
    {
      name: 'docmind-ingestion',
      redact: {
        remove: true,
        paths: [
          'apiKey',
          'credentials',
          'authorization',
          'url',
          'text',
          '*.apiKey',
          '*.credentials',
          '*.authorization',
          '*.url',
          '*.text',
        ],
      },
    },
    options.logStream,
  );
  const key = config.OPENAI_API_KEY;
  if (config.EMBEDDING_PROVIDER === 'openai' && !key)
    throw new Error('Invalid worker configuration (OPENAI_API_KEY).');
  const embeddings =
    options.embeddings ??
    (config.EMBEDDING_PROVIDER === 'openai' && key
      ? new OpenAIEmbeddingProvider(key, config.EMBEDDING_BATCH_SIZE)
      : new FakeEmbeddingProvider());
  const { db, close } = createDatabase(config.DATABASE_URL);
  const storage = createDownloadStorage(config);
  const shutdown = new AbortController();
  const worker = new Worker<unknown, void>(
    QUEUE_NAMES.ingestion,
    async (job, _token, jobSignal) => {
      const payload = ingestionJobSchema.safeParse(job.data);
      if (!payload.success || job.id !== payload.data.documentId)
        throw new UnrecoverableError('Invalid ingestion job payload.');
      const log = logger.child({ jobId: job.id, ...payload.data });
      const signal = jobSignal ? AbortSignal.any([jobSignal, shutdown.signal]) : shutdown.signal;
      try {
        await processDocument(payload.data, {
          db: {
            get: (...args) => getDocument(db, ...args),
            begin: (...args) => beginDocumentIngestion(db, ...args),
            update: (...args) => updateDocumentStatus(db, ...args),
            quota: (...args) => getIngestionQuota(db, ...args),
            finish: (...args) => finishDocumentIngestion(db, ...args),
          },
          parsers: {
            parse: (buffer, mimeType, abortSignal) =>
              parse(
                buffer,
                mimeType,
                {
                  maxPages: config.WORKER_MAX_PAGES,
                  maxCharacters: config.WORKER_MAX_EXTRACTED_CHARS,
                  timeoutMs: config.WORKER_PARSE_TIMEOUT_MS,
                },
                abortSignal,
              ),
          },
          storage,
          embeddings,
          logger: log,
          clock: { now: () => new Date() },
          signal,
          config: {
            maxBytes: config.WORKER_MAX_FILE_BYTES,
            maxChunks: config.WORKER_MAX_CHUNKS,
            batchSize: config.EMBEDDING_BATCH_SIZE,
            pricePerMillionTokens:
              config.EMBEDDING_PROVIDER === 'openai'
                ? config.OPENAI_EMBEDDING_PRICE_PER_MILLION
                : 0,
          },
          isFinalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
          progress: async (done, total) => {
            await job.updateProgress({ done, total });
          },
        });
      } catch (error) {
        // BullMQ persists failures. Pass only application-owned messages.
        if (error instanceof PermanentIngestionError) throw new UnrecoverableError(error.message);
        // eslint-disable-next-line preserve-caught-error -- Dependency errors may contain secrets or document text.
        throw new Error(genericIngestionFailure);
      }
    },
    {
      connection: { url: config.REDIS_URL, maxRetriesPerRequest: null },
      prefix: config.QUEUE_PREFIX,
      concurrency: config.WORKER_CONCURRENCY,
      autorun: false,
    },
  );
  worker.on('ready', () => logger.info({ stage: 'ready' }, 'DocMind worker is ready'));
  worker.on('failed', (job, error) => {
    const payload = ingestionJobSchema.safeParse(job?.data);
    logger.warn({
      jobId: job?.id,
      ...(payload.success ? payload.data : {}),
      stage: 'job_failed',
      attempts: job?.attemptsMade,
      permanent: error instanceof UnrecoverableError,
    });
  });
  worker.on('stalled', (jobId) => logger.warn({ jobId, stage: 'stalled' }));
  worker.on('error', () => logger.error({ stage: 'worker_error' }));
  void worker.run().catch(() => logger.error({ stage: 'worker_stopped' }));

  let stopping: Promise<boolean> | undefined;
  async function stop() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const graceful = await Promise.race([
        worker.close().then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), config.WORKER_SHUTDOWN_TIMEOUT_MS);
        }),
      ]);
      if (!graceful) {
        logger.warn({ stage: 'shutdown_timeout' });
        shutdown.abort();
        worker.cancelAllJobs('Shutdown timeout');
        void worker.disconnect().catch(() => {});
      }
      return graceful;
    } finally {
      clearTimeout(timer);
      storage.close();
      await close(5);
    }
  }

  return { worker, close: () => (stopping ??= stop()) };
}
