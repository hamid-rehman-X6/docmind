import { defineConfig } from '@playwright/test';
const port = Number(process.env.E2E_WEB_PORT ?? 3000);
const origin = 'http://localhost:' + port;
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 120000,
  expect: { timeout: 20000 },
  use: {
    actionTimeout: 16000,
    baseURL: origin,
    channel: 'chrome',
    viewport: { width: 1280, height: 900 },
  },
  webServer: [
    {
      command: 'node --conditions=docmind-source --env-file=../../.env e2e/backend.mts',
      url: 'http://127.0.0.1:3101/health',
      env: { E2E_WEB_ORIGIN: origin },
      timeout: 90000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      command: 'node node_modules/next/dist/bin/next dev --port ' + port,
      env: { API_ORIGIN: 'http://127.0.0.1:3101', DOCMIND_NEXT_DIST_DIR: '.next/e2e' },
      url: origin,
      timeout: 120000,
    },
  ],
});
