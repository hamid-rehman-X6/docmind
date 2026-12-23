import { argv, env } from 'node:process';
import { createDatabase, getDocument, prepareFailedIngestionRetry } from '@docmind/db';
import { ingestionJobSchema, QUEUE_NAMES } from '@docmind/shared';
import { Queue } from 'bullmq';
import { parseConfig, queueConfigSchema } from './config.ts';

async function main() {
  const args = argv.slice(2).filter((arg) => arg !== '--');
  if (args.length && (args.length !== 2 || args[0] !== '--retry'))
    throw new Error('Usage: pnpm queue:failed [-- --retry <jobId>]');
  const config = parseConfig(queueConfigSchema, env);
  const queue = new Queue<unknown>(QUEUE_NAMES.ingestion, {
    prefix: config.QUEUE_PREFIX,
    connection: {
      url: config.REDIS_URL,
      enableOfflineQueue: false,
      retryStrategy: () => null,
      connectTimeout: 5000,
      commandTimeout: 5000,
    },
  });
  queue.on('error', () => {});
  try {
    const id = args[1];
    if (!id) {
      const jobs = await queue.getFailed(0, 99);
      console.table(
        jobs.map((job) => {
          const data = ingestionJobSchema.safeParse(job.data);
          return {
            id: job.id,
            documentId: data.success ? data.data.documentId : null,
            reason: job.failedReason,
            attempts: job.attemptsMade,
          };
        }),
      );
      return;
    }
    const job = await queue.getJob(id);
    const data = ingestionJobSchema.safeParse(job?.data);
    if (!job || !data.success || data.data.documentId !== id || !(await job.isFailed())) {
      console.error('Failed ingestion job not found.');
      process.exitCode = 1;
      return;
    }
    const { workspaceId, documentId } = data.data;
    const { db, close } = createDatabase(config.DATABASE_URL);
    try {
      const document = await getDocument(db, workspaceId, documentId);
      if (
        document?.status !== 'queued' &&
        !(await prepareFailedIngestionRetry(db, workspaceId, documentId))
      ) {
        console.error('This document is no longer eligible for retry.');
        process.exitCode = 1;
        return;
      }
      await job.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
      console.log(`Retried ${documentId}.`);
    } finally {
      await close(5);
    }
  } finally {
    await queue.close();
  }
}

void main().catch(() => {
  console.error('Queue inspection failed. Check the Redis connection and command arguments.');
  process.exitCode = 1;
});
