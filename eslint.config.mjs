import { globalIgnores } from 'eslint/config';
import config from '@docmind/config/eslint';

export default [
  ...config,
  globalIgnores([
    '.agents/',
    '.codex/',
    '.cache/',
    '**/mockServiceWorker.js',
    '**/test-results/',
    '**/playwright-report/',
  ]),
];
