import { readWorkerConfig } from './config.ts';
import { startIngestionWorker } from './worker.ts';

try {
  const config = readWorkerConfig();
  const runner = startIngestionWorker(config);
  async function shutdown() {
    try {
      if (!(await runner.close())) process.exit(1);
    } catch {
      process.exit(1);
    }
  }
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
} catch (error) {
  const message =
    error instanceof Error && error.message.startsWith('Invalid worker configuration')
      ? error.message
      : 'DocMind worker could not start.';
  console.error(JSON.stringify({ level: 'error', stage: 'startup', message }));
  process.exitCode = 1;
}
