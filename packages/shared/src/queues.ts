import { z } from 'zod';

export const QUEUE_NAMES = { ingestion: 'docmind-ingestion' } as const;

export const ingestionJobSchema = z.strictObject({
  documentId: z.uuid(),
  workspaceId: z.uuid(),
  requestId: z
    .string()
    .regex(/^[a-z0-9._:-]{1,96}$/i)
    .optional(),
});
export type IngestionJob = z.infer<typeof ingestionJobSchema>;

export const ingestionJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1_000 },
  removeOnComplete: { count: 1_000 },
  removeOnFail: false,
} as const;
