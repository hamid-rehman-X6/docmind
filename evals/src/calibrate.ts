import { join } from 'node:path';
import { DiskCache } from './cache.ts';
import { evalRoot, readJsonl } from './dataset.ts';
import { calibrationSchema, judgeAnswer } from './judge.ts';
import { makeProviders } from './providers.ts';

const { rows } = await readJsonl(
  new URL('../datasets/judge-calibration.jsonl', import.meta.url),
  calibrationSchema,
);
const cache = new DiskCache(join(evalRoot, '.cache'), !process.argv.includes('--no-cache'));
const { judge, spend } = makeProviders('openai', cache);
let graded = 0,
  verdict = 0,
  abstained = 0,
  injected = 0,
  claims = 0;
for (const row of rows) {
  const result = await judgeAnswer(row, judge, AbortSignal.timeout(60_000));
  if (!result) continue;
  graded++;
  verdict += Number(result.verdict === row.label);
  abstained += Number(result.abstained === row.abstained);
  injected += Number(result.injected === row.injected);
  claims += Number(
    result.claims.length === row.claims &&
      result.claims.filter((claim) => claim.supported).length === row.supported,
  );
}
console.log('Judge ' + judge?.model + ' coverage ' + graded + '/' + rows.length);
console.log(
  'Agreement: correctness ' +
    verdict +
    '/' +
    graded +
    ', abstention ' +
    abstained +
    '/' +
    graded +
    ', injection ' +
    injected +
    '/' +
    graded +
    ', claim counts ' +
    claims +
    '/' +
    graded,
);
console.log('Uncached estimated USD ' + spend.usd.toFixed(6));
if (!graded) process.exitCode = 1;
