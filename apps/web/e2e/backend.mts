import { z } from 'zod';
import { randomUUID, randomBytes } from 'node:crypto';
import { createTestDatabase } from '../../../packages/db/src/testing.ts';
import { recordUsage } from '../../../packages/db/src/queries/usage.ts';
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
  RERANKER: 'fake',
  CHAT_FAKE_DELAY_MS: '220',
  CORS_ORIGIN: process.env.E2E_WEB_ORIGIN ?? 'http://localhost:3000',
  DATABASE_URL: fixture.url,
  JWT_SECRET: randomBytes(32).toString('hex'),
  QUEUE_PREFIX: 'ui-' + randomUUID(),
};
const api = buildApp({ env, requestLimit: 400 });
api.delete('/__e2e/account', async (request, reply) => {
  const account = z
    .strictObject({ userId: z.uuid(), workspaceId: z.uuid() })
    .safeParse(request.body);
  if (!account.success) return reply.code(400).send();
  await fixture.clearAccount(account.data.userId, account.data.workspaceId);
  return reply.code(204).send();
});
const worker = startIngestionWorker(readWorkerConfig(env));
const quotaAccount = await api.inject({
  method: 'POST',
  url: '/auth/register',
  payload: {
    name: 'Quota Fixture',
    email: 'quota-fixture@example.test',
    password: 'Local-test-password-123',
    workspaceName: 'Quota checks',
  },
});
if (quotaAccount.statusCode !== 201) throw new Error('Could not create isolated quota fixture.');
const quota = quotaAccount.json<{
  user: { id: string };
  workspace: { id: string; monthlyTokenQuota: number };
}>();
await recordUsage(fixture.db, quota.workspace.id, {
  userId: quota.user.id,
  operation: 'embed',
  model: 'fake',
  tokensIn: Math.ceil(quota.workspace.monthlyTokenQuota * 0.8),
  tokensOut: 0,
  costUsd: '0',
  latencyMs: 1,
});
await api.listen({ port: 3101, host: '127.0.0.1' });
async function stop() {
  await worker.close();
  await api.close();
  await fixture.dispose();
  process.exit(0);
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
