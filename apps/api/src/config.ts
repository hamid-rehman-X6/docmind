import { env } from 'node:process';
import { storageConfigSchema, storageEnv, type StorageConfig } from '@docmind/shared';
import { z } from 'zod';
import { chatEnv, type ChatConfig } from './modules/chat/config.ts';

export type { StorageConfig } from '@docmind/shared';

const secondsByUnit: Record<string, number> = { s: 1, m: 60, h: 3600 };
const accessTtl = z
  .string()
  .regex(/^[1-9]\d{0,5}[smh]$/)
  .default('15m')
  .transform((value) => {
    const magnitude = Number(value.slice(0, -1));
    return magnitude * (secondsByUnit[value.slice(-1)] ?? 0);
  })
  .pipe(z.int().min(1).max(86_400));

const corsOrigin = z
  .string()
  .default('http://localhost:3000')
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && value === url.origin;
  });

const databaseConfig = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/, hostname: /.+/ }),
});

const configSchema = databaseConfig.extend({
  JWT_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: accessTtl,
  REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  CORS_ORIGIN: corsOrigin,
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  REDIS_URL: z.url({ protocol: /^rediss?$/, hostname: /.+/ }),
  QUEUE_PREFIX: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+$/)
    .default('bull'),
  UPLOAD_MAX_BYTES: z.coerce
    .number()
    .pipe(
      z
        .int()
        .positive()
        .max(5 * 1024 ** 3),
    )
    .default(25 * 1024 ** 2),
  WORKSPACE_MAX_DOCUMENTS: z.coerce.number().pipe(z.int().positive()).default(100),
  WORKSPACE_MAX_STORAGE_BYTES: z.coerce
    .number()
    .pipe(z.int().positive())
    .default(1024 ** 3),
});

export type ApiConfig = z.output<typeof configSchema> & StorageConfig & ChatConfig;

export class InvalidConfig extends Error {}

function parseConfig<Schema extends z.ZodType>(schema: Schema, source: unknown): z.output<Schema> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map(({ path }) => path.join('.')))];
    throw new InvalidConfig(`Invalid API configuration (${names.join(', ')}).`);
  }
  return result.data;
}

export function readStorageConfig(source: NodeJS.ProcessEnv = env): StorageConfig {
  return parseConfig(storageConfigSchema, storageEnv(source));
}

export function readDatabaseUrl(source: NodeJS.ProcessEnv = env) {
  return parseConfig(databaseConfig, source).DATABASE_URL;
}

export function readConfig(source: NodeJS.ProcessEnv = env): ApiConfig {
  return {
    ...parseConfig(configSchema, source),
    ...readStorageConfig(source),
    ...parseConfig(chatEnv, source),
  };
}
