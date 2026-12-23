import { z } from 'zod';

const blankAsUndefined = (value: unknown) => (value === '' ? undefined : value);
const credential = z.preprocess(blankAsUndefined, z.string().min(1).optional());

export const storageConfigSchema = z
  .object({
    S3_ENDPOINT: z
      .preprocess(blankAsUndefined, z.url({ protocol: /^https?$/, hostname: /.+/ }).optional())
      .refine((value) => {
        if (!value) return true;
        const url = new URL(value);
        return !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
      }),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
    S3_ACCESS_KEY: credential,
    S3_SECRET_KEY: credential,
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
  })
  .refine((value) => Boolean(value.S3_ACCESS_KEY) === Boolean(value.S3_SECRET_KEY), {
    message: 'Provide both S3 credentials or use the AWS credential chain.',
    path: ['S3_ACCESS_KEY'],
  });

export type StorageConfig = z.output<typeof storageConfigSchema>;

export function storageEnv(source: Record<string, string | undefined>) {
  return {
    ...source,
    S3_ACCESS_KEY: source.S3_ACCESS_KEY ?? source.S3_ACCESS_KEY_ID,
    S3_SECRET_KEY: source.S3_SECRET_KEY ?? source.S3_SECRET_ACCESS_KEY,
    S3_FORCE_PATH_STYLE: source.S3_FORCE_PATH_STYLE ?? (source.S3_ENDPOINT ? 'true' : 'false'),
  };
}
