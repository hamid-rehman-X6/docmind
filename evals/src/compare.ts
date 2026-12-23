import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { repoRoot } from './dataset.ts';
import { mean, ranks } from './metrics.ts';
import type { Results, Row } from './results.ts';

const [left, right] = process.argv.slice(2).filter((v) => v !== '--');
if (!left || !right) throw new Error('Usage: pnpm eval:compare -- <a.json> <b.json>');
const [a, b] = await Promise.all(
  [left, right].map(
    async (file) => JSON.parse(await readFile(resolve(repoRoot, file), 'utf8')) as Results,
  ),
);
if (!a || !b || a.version !== 1 || b.version !== 1) throw new Error('Invalid evaluation results.');
if (a.provider !== b.provider || a.datasetSha256 !== b.datasetSha256 || a.split !== b.split)
  throw new Error('Compare runs with the same dataset, split, and provider.');
if (a.provider === 'fake') console.log('Fake-provider comparison is an execution diagnostic only.');
const split = a.split === 'dev' ? 'dev' : 'test';
const measures: [string, (row: Row) => number | undefined][] = [
  ...ranks.flatMap((k, i): [string, (row: Row) => number | undefined][] => [
    ['Hit@' + k, (row) => (row.answerable ? row.retrieval.hit[i] : undefined)],
    ['Recall@' + k, (row) => (row.answerable ? row.retrieval.recall[i] : undefined)],
  ]),
  ['MRR', (row) => (row.answerable ? row.retrieval.mrr : undefined)],
  ['Precision', (row) => (row.answerable ? row.retrieval.precision : undefined)],
  ['Correct', (row) => row.quality?.correct],
  ['Groundedness', (row) => row.quality?.supported ?? undefined],
  ['Latency ms', (row) => row.timings.total],
  ['Cost USD', (row) => row.cost],
];
console.log('| Config | Measure | Delta B − A | Matched n |\n| --- | --- | --- | --- |');
for (const config of a.configs.filter((value) => b.configs.includes(value))) {
  const source = a.rows.filter((row) => row.config === config && row.split === split);
  const target = new Map(
    b.rows
      .filter((row) => row.config === config && row.split === split)
      .map((row) => [row.id, row]),
  );
  for (const [name, measure] of measures) {
    const values = source.flatMap((row) => {
      const other = target.get(row.id);
      if (!other) return [];
      const before = measure(row),
        after = measure(other);
      return before === undefined || after === undefined ? [] : [after - before];
    });
    console.log(
      '| ' + [config, name, mean(values)?.toFixed(6) ?? '—', values.length].join(' | ') + ' |',
    );
  }
}
