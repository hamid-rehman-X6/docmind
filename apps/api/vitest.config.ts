import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@docmind\/rag$/,
        replacement: fileURLToPath(new URL('../../packages/rag/src/index.ts', import.meta.url)),
      },
      {
        find: /^@docmind\/shared$/,
        replacement: fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
      },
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
