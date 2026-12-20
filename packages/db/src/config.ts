import { existsSync } from 'node:fs';
import { env, loadEnvFile } from 'node:process';
import { z } from 'zod';

export const databaseUrlSchema = z.url({ protocol: /^postgres(?:ql)?$/, hostname: /.+/ });

export function getOptionalDatabaseUrl() {
  // The workspace database commands run with packages/db as their working directory.
  const envPath = '../../.env';
  if (existsSync(envPath)) {
    loadEnvFile(envPath);
  }

  return databaseUrlSchema.optional().parse(env.DATABASE_URL);
}

export function getDatabaseUrl() {
  const url = getOptionalDatabaseUrl();
  if (!url) {
    throw new Error('Set DATABASE_URL in the root .env file or in the shell.');
  }

  return url;
}
