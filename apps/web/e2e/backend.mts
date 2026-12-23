import { randomUUID, randomBytes } from 'node:crypto';
import { createTestDatabase } from '../../../packages/db/src/testing.ts';
import { buildApp } from '../../api/src/app.ts';
import { readWorkerConfig } from '../../worker/src/config.ts';
import { startIngestionWorker } from '../../worker/src/worker.ts';
const database = process.env.DATABASE_URL;
if (
  !database ||
  [database, process.env.REDIS_URL, process.env.S3_ENDPOINT].some(
    (v) => !v || !['localhost', '127.0.0.1'].includes(new URL(v).hostname),
  )
)
  throw new Error('E2E requires local Docker services.');
const fixture = await createTestDatabase(database);
const env = {
  ...process.env,
  NODE_ENV: 'test',
  EMBEDDING_PROVIDER: 'fake',
  CHAT_PROVIDER: 'fake',
  CHAT_FAKE_DELAY_MS: '220',
  CORS_ORIGIN: process.env.E2E_WEB_ORIGIN ?? 'http://localhost:3000',
  DATABASE_URL: fixture.url,
  JWT_SECRET: randomBytes(32).toString('hex'),
  QUEUE_PREFIX: 'ui-' + randomUUID(),
};
const api = buildApp({ env, requestLimit: 400 });
const worker = startIngestionWorker(readWorkerConfig(env));
await api.listen({ port: 3101, host: '127.0.0.1' });
async function stop() {
  await worker.close();
  await api.close();
  await fixture.dispose();
  process.exit(0);
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
