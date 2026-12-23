import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { repoRoot } from './dataset.ts';
import { report } from './report.ts';
import type { Results } from './results.ts';

const [file] = process.argv.slice(2).filter((v) => v !== '--');
if (!file) throw new Error('Usage: pnpm eval:report -- <results.json>');
const result = JSON.parse(await readFile(resolve(repoRoot, file), 'utf8')) as Results;
if (result.version !== 1 || !Array.isArray(result.rows))
  throw new Error('Invalid evaluation results.');
console.log(report(result));
