import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 120000,
  expect: { timeout: 20000 },
  use: {
    actionTimeout: 16000,
    baseURL: 'http://localhost:3000',
    channel: 'chrome',
    viewport: { width: 1280, height: 900 },
  },
  webServer: [
    {
      command: 'node --conditions=docmind-source --env-file=../../.env e2e/backend.mts',
      url: 'http://127.0.0.1:3101/health',
      timeout: 90000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      command: 'node node_modules/next/dist/bin/next dev --port 3000',
      env: { API_ORIGIN: 'http://127.0.0.1:3101', NEXT_PUBLIC_MOCK_PENDING_ENDPOINTS: 'true' },
      url: 'http://localhost:3000',
      timeout: 120000,
    },
  ],
});
