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
      if (existing) {
        const previous = ingestionJobSchema.safeParse(existing.data);
        if (
          !previous.success ||
          previous.data.workspaceId !== payload.workspaceId ||
          previous.data.documentId !== payload.documentId
        )
          throw new Error('Ingestion job ownership mismatch.');
        if (await existing.isFailed()) await existing.remove();
      }
    }
    await queue.add('ingest', payload, { ...ingestionJobOptions, jobId });
  }

  async function inspectFailure(workspaceId: string, documentId: string) {
    const job = await queue.getJob(documentId);
    if (!job || job.id !== documentId) return null;
    const payload = ingestionJobSchema.safeParse(job.data);
    return payload.success &&
      payload.data.workspaceId === workspaceId &&
      payload.data.documentId === documentId
      ? job.failedReason || null
      : null;
  }
  return {
    enqueueIngestion,
    inspectFailure,
    close: () => queue.close(),
    async ping() {
      await (await queue.client).get(prefix + ':docmind:worker-heartbeat');
    },
    async workerHeartbeat() {
      const client = await queue.client;
      const [current, last] = await Promise.all([
        client.get(prefix + ':docmind:worker-heartbeat'),
        client.get(prefix + ':docmind:worker-last-seen'),
      ]);
      const time = Number(current ?? last);
      return Number.isFinite(time) && time > 0 ? new Date(time).toISOString() : null;
    },
  };
}

export type IngestionQueue = ReturnType<typeof createIngestionQueue>;
