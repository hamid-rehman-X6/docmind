import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@docmind\/db$/,
        replacement: fileURLToPath(new URL('../../packages/db/src/index.ts', import.meta.url)),
      },
      {
        find: /^@docmind\/db\/testing$/,
        replacement: fileURLToPath(new URL('../../packages/db/src/testing.ts', import.meta.url)),
      },
    ],
  },
});
