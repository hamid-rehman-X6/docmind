import { buildApp } from './app.ts';
import { InvalidConfig } from './config.ts';

let app: ReturnType<typeof buildApp> | undefined;
try {
  app = buildApp();
  await app.listen({ host: '127.0.0.1', port: 3001 });
} catch (error) {
  console.error(error instanceof InvalidConfig ? error.message : 'DocMind API failed to start.');
  await app?.close();
  process.exitCode = 1;
}
