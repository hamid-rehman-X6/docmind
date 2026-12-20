import { defineConfig } from 'drizzle-kit';
import { getOptionalDatabaseUrl } from './src/config.ts';

const url = getOptionalDatabaseUrl();

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './drizzle',
  ...(url ? { dbCredentials: { url } } : {}),
});
