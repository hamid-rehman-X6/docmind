import { z } from 'zod';

export const greetingSchema = z.object({ message: z.string().min(1) });
export type Greeting = z.infer<typeof greetingSchema>;

export const greeting: Greeting = { message: 'Hello from DocMind shared' };

export {
  QUEUE_NAMES,
  ingestionJobSchema,
  ingestionJobOptions,
  type IngestionJob,
} from './queues.ts';
export { storageConfigSchema, storageEnv, type StorageConfig } from './storage-config.ts';
export * from './activity/event.ts';
export * from './activity/buffer.ts';
export * from './activity/quota.ts';
