import { env } from 'node:process';
import { z } from 'zod';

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

const configSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/, hostname: /.+/ }),
  JWT_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: accessTtl,
  REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  CORS_ORIGIN: corsOrigin,
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
});

export type ApiConfig = z.output<typeof configSchema>;

export class InvalidConfig extends Error {}

export function readConfig(source: NodeJS.ProcessEnv = env): ApiConfig {
  const result = configSchema.safeParse(source);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map(({ path }) => path.join('.')))];
    throw new InvalidConfig(`Invalid API configuration (${names.join(', ')}).`);
  }
  return result.data;
}
