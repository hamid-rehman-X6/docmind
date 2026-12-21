import {
  ingestionJobOptions,
  ingestionJobSchema,
  QUEUE_NAMES,
  type IngestionJob,
} from '@docmind/shared';
import { Queue } from 'bullmq';

export function createIngestionQueue(redisUrl: string, prefix: string) {
  const queue = new Queue<IngestionJob, void, 'ingest'>(QUEUE_NAMES.ingestion, {
    prefix,
    connection: {
      url: redisUrl,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      commandTimeout: 5_000,
    },
  });
  // Individual commands report failures to the API without logging connection details.
  queue.on('error', () => {});

  async function enqueueIngestion(input: IngestionJob, retry = false) {
    const payload = ingestionJobSchema.parse(input);
    const jobId = payload.documentId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        queue.waitUntilReady(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Redis connection timed out.')), 3_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (retry) {
      const existing = await queue.getJob(jobId);
      if (existing && (await existing.isFailed())) await existing.remove();
    }
    await queue.add('ingest', payload, { ...ingestionJobOptions, jobId });
  }

  return { enqueueIngestion, close: () => queue.close() };
}

export type IngestionQueue = ReturnType<typeof createIngestionQueue>;
