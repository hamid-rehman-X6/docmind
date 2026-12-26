import { embeddingEnv } from '@docmind/rag';
import { env } from 'node:process';
import { storageConfigSchema, storageEnv } from '@docmind/shared';
import { z } from 'zod';

export const queueConfigSchema = z.object({
  REDIS_URL: z.url({ protocol: /^rediss?$/, hostname: /.+/ }),
  QUEUE_PREFIX: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+$/)
    .default('bull'),
  DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/, hostname: /.+/ }),
});

const integer = (maximum: number) => z.coerce.number().int().min(1).max(maximum);
const ingestionConfig = queueConfigSchema
  .extend({
    ...embeddingEnv,
    WORKER_CONCURRENCY: integer(16).default(2),
    WORKER_MAX_FILE_BYTES: integer(128 * 1024 ** 2).default(25 * 1024 ** 2),
    WORKER_MAX_PAGES: integer(10_000).default(500),
    WORKER_MAX_EXTRACTED_CHARS: integer(5_000_000).default(1_000_000),
    WORKER_PARSE_TIMEOUT_MS: integer(300_000).default(30_000),
    WORKER_MAX_CHUNKS: integer(2000).default(1000),
    WORKER_SHUTDOWN_TIMEOUT_MS: integer(600_000).default(60_000),
    EMBEDDING_BATCH_SIZE: integer(2048).default(64),
  })
  .refine(
    (value) => value.EMBEDDING_PROVIDER !== 'openai' || Boolean(value.OPENAI_API_KEY?.trim()),
    {
      message: 'Provide the API key for the OpenAI embedding provider.',
      path: ['OPENAI_API_KEY'],
    },
  )
  .refine(
    (value) => value.EMBEDDING_PROVIDER !== 'openrouter' || Boolean(value.OPENROUTER_API_KEY),
    {
      message: 'Provide the API key for OpenRouter.',
      path: ['OPENROUTER_API_KEY'],
    },
  );

export function parseConfig<T extends z.ZodType>(schema: T, source: unknown): z.output<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map(({ path }) => path.join('.')))];
    throw new Error(`Invalid worker configuration (${fields.join(', ')}).`);
  }
  return result.data;
}

export function readWorkerConfig(source: NodeJS.ProcessEnv = env) {
  return {
    ...parseConfig(ingestionConfig, source),
    ...parseConfig(storageConfigSchema, storageEnv(source)),
  };
}

export type WorkerConfig = ReturnType<typeof readWorkerConfig>;
