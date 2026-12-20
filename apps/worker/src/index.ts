import { Worker } from 'bullmq';

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) {
  throw new Error('Set REDIS_URL in the root .env or the shell environment.');
}

const worker = new Worker<unknown, string>(
  'docmind-hello',
  async () => 'Hello from DocMind worker',
  {
    connection: { url: redisUrl },
  },
);

worker.on('error', (error) => console.error(error));
worker.once('ready', () => console.log('DocMind worker is ready'));

process.once('SIGINT', () => void worker.close());
process.once('SIGTERM', () => void worker.close());
