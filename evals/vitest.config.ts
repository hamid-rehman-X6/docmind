import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@docmind\/rag$/,
        replacement: fileURLToPath(new URL('../packages/rag/src/index.ts', import.meta.url)),
      },
    ],
  },
});
