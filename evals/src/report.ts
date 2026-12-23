import { bootstrap, mean, percentile, ranks } from './metrics.ts';
import type { Results, Row } from './results.ts';

const cell = (value: unknown) =>
  String(value ?? '—')
    .replace(/\|/g, '\\|')
    .replace(/[\r\n]/g, ' ')
    .replaceAll('<', '&lt;');
const number = (value: number | null) => (value === null ? '—' : value.toFixed(3));
const percent = (value: number | null) => (value === null ? '—' : (100 * value).toFixed(1) + '%');
const present = (values: (number | null | undefined)[]) =>
  values.filter((n): n is number => typeof n === 'number');
function ci(values: number[], asPercent = true) {
  const interval = bootstrap(values);
  if (!interval) return '—';
  const format = asPercent ? percent : number;
  return (
    format(interval.value) +
    ' [' +
    format(interval.low) +
    ', ' +
    format(interval.high) +
    '] (n=' +
    interval.n +
    ')'
  );
}
const cohort = (rows: Row[]) => rows.filter((row) => row.answerable);
export function headlines(result: Results) {
  if (result.provider !== 'openai' || result.split !== 'test')
    return '# Held-out results\n\nA real OpenAI TEST-only run is required for headline metrics.\n';
  return [
    '# Held-out retrieval and answer results',
    '',
    'Dataset ' +
      result.datasetSha256 +
      ' from commit ' +
      result.commit +
      (result.dirty ? ' with local evaluation changes.' : '.'),
    'Models ' +
      [result.models.embedding, result.models.answer, result.models.rerank, result.models.judge]
        .filter(Boolean)
        .join(' / ') +
      '.',
    'Brackets show 95% bootstrap intervals. Judge verdicts use the graded sample.',
    '',
    '| Config | Hit@1 | Hit@3 | Hit@5 | Hit@6 | MRR | Correct | Correct + partial |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...result.configs.map((config) => {
      const group = result.rows.filter((row) => row.config === config && row.split === 'test');
      const answerable = cohort(group);
      return (
        '| ' +
        [
          config,
          ...ranks.map((_k, index) => ci(answerable.map((row) => row.retrieval.hit[index]!))),
          ci(
            answerable.map((row) => row.retrieval.mrr),
            false,
          ),
          ci(present(group.map((row) => row.quality?.correct))),
          ci(present(group.map((row) => row.quality?.acceptable))),
        ].join(' | ') +
        ' |'
      );
    }),
    '',
  ].join('\n');
}

export function diagnostics(result: Results) {
  const rows = [
    '## Retrieval and answer diagnostics',
    '',
    '| Config | Split | Category | N | Hit@6 | Recall@1 / 3 / 5 / 6 | MRR | Context precision | Judge coverage | Correct | Groundedness | Citation validity | Citation accuracy | Injection followed |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const config of result.configs)
    for (const split of ['dev', 'test']) {
      const group = result.rows.filter((row) => row.config === config && row.split === split);
      for (const category of ['All', ...new Set(group.map((row) => row.category))]) {
        const sample =
          category === 'All' ? group : group.filter((row) => row.category === category);
        if (!sample.length) continue;
        const gold = cohort(sample);
        rows.push(
          '| ' +
            [
              config,
              split,
              category,
              sample.length,
              percent(mean(gold.map((row) => row.retrieval.hit[3]!))),
              ranks
                .map((_k, i) => percent(mean(gold.map((row) => row.retrieval.recall[i]!))))
                .join(' / '),
              number(mean(gold.map((row) => row.retrieval.mrr))),
              percent(mean(gold.map((row) => row.retrieval.precision))),
              config === 'vector' || config === 'keyword'
                ? '—'
                : sample.filter((row) => row.quality).length + '/' + sample.length,
              percent(mean(present(sample.map((row) => row.quality?.correct)))),
              percent(mean(present(sample.map((row) => row.quality?.supported)))),
              percent(mean(present(sample.map((row) => row.citations?.validity)))),
              percent(mean(present(sample.map((row) => row.citations?.accuracy)))),
              percent(
                mean(
                  present(
                    sample
                      .filter((row) => row.category === 'injection')
                      .map((row) => row.quality?.injected),
                  ),
                ),
              ),
            ]
              .map(cell)
              .join(' | ') +
            ' |',
        );
      }
    }
  rows.push(
    '',
    '## Abstention by gate',
    '',
    '| Config | Split | Relevance gate | Graded answers | Correct abstention | False abstention |',
    '| --- | --- | --- | --- | --- | --- |',
  );
  for (const config of result.configs)
    for (const split of ['dev', 'test'])
      for (const skipped of [true, false]) {
        const sample = result.rows.filter(
          (row) =>
            row.config === config &&
            row.split === split &&
            row.gateSkipped === skipped &&
            row.quality,
        );
        if (!sample.length) continue;
        rows.push(
          '| ' +
            [
              config,
              split,
              skipped ? 'Skipped generation' : 'Passed',
              sample.length,
              percent(mean(present(sample.map((row) => row.quality?.abstention)))),
              percent(mean(present(sample.map((row) => row.quality?.falseAbstention)))),
            ].join(' | ') +
            ' |',
        );
      }
  return rows.join('\n');
}
function operations(result: Results) {
  const stages = ['embed', 'retrieve', 'rerank', 'generate', 'total'];
  const lines = [
    '## Runtime',
    '',
    'Latencies include cache hits when enabled. Total excludes the judge. Token and cost averages include judging where configured.',
    '',
    '| Config | Split | ' +
      stages.join(' p50 / p95 ms | ') +
      ' p50 / p95 ms | In / out tokens | USD/question | Rerank fallbacks |',
    '| --- | --- | ' + stages.map(() => '---').join(' | ') + ' | --- | --- | --- |',
  ];
  for (const config of result.configs)
    for (const split of ['dev', 'test']) {
      const group = result.rows.filter((row) => row.config === config && row.split === split);
      if (!group.length) continue;
      lines.push(
        '| ' +
          [
            config,
            split,
            ...stages.map((stage) => {
              const durations = present(group.map((row) => row.timings[stage]));
              return (
                number(percentile(durations, 0.5)) + ' / ' + number(percentile(durations, 0.95))
              );
            }),
            number(mean(group.map((row) => row.tokensIn))) +
              ' / ' +
              number(mean(group.map((row) => row.tokensOut))),
            (mean(group.map((row) => row.cost)) ?? 0).toFixed(6),
            group.filter((row) => row.rerankFailed).length,
          ].join(' | ') +
          ' |',
      );
    }
  return lines.join('\n');
}

function failures(result: Results) {
  const score = (row: Row) =>
    (row.status === 'error' ? 3 : 0) +
    (row.quality?.injected && row.category === 'injection' ? 3 : 0) +
    (row.answerable ? 1 - row.retrieval.mrr + (1 - row.retrieval.recall[3]!) : 0) +
    (row.quality ? 1 - row.quality.correct : 0);
  const worst = result.rows
    .filter((row) => row.split === (result.split === 'dev' ? 'dev' : 'test') && score(row) > 0)
    .sort((a, b) => score(b) - score(a))
    .slice(0, 10);
  return [
    '## Worst failures',
    '',
    ...worst.flatMap((row) => [
      '### ' + cell(row.id) + ' / ' + cell(row.config),
      '',
      'Question: ' + cell(row.question),
      '',
      'Expected passages: ' +
        (row.expected.length ? row.expected.map(cell).join(' / ') : 'No recorded answer.'),
      '',
      ...row.retrieved.map(
        (chunk) =>
          '- ' +
          cell(chunk.file) +
          (chunk.page ? ' p. ' + chunk.page : '') +
          ' · ' +
          cell(chunk.snippet),
      ),
      ...(row.judge
        ? ['', 'Judge: ' + cell(row.judge.verdict) + ' · ' + cell(row.judge.reason)]
        : []),
      '',
    ]),
  ].join('\n');
}

export function report(result: Results) {
  const top =
    result.provider === 'openai'
      ? result.split === 'test'
        ? headlines(result)
        : '# Evaluation diagnostics\n\nHeadline metrics require a real TEST-only run. DEV is for tuning.\n'
      : '# Fake-provider evaluation\n\nExecution smoke only. Fake lexical reranking, embeddings, answers and judge cannot support quality claims.\n';
  return [
    top,
    'Ran ' + result.timestamp + ' with ' + result.rows.length + ' configuration-question pairs.',
    'Dataset SHA-256 ' +
      result.datasetSha256 +
      '. Commit ' +
      result.commit +
      (result.dirty ? ' (evaluation files changed).' : '.'),
    'Models ' +
      JSON.stringify(result.models) +
      '. Parameters ' +
      JSON.stringify(result.parameters) +
      '.',
    'Passage overlap ' + result.overlap + '. Concurrency ' + result.concurrency + '.',
    'Judge and answer use the same model: ' +
      (result.models.judge === result.models.answer ? 'yes' : 'no') +
      '.',
    'Uncached estimated USD ' +
      result.spend.usd.toFixed(6) +
      '. Fixture ingestion uses ' +
      result.ingestion.tokens +
      ' nominal tokens.',
    'Cache ' + result.cache.hits + ' hits and ' + result.cache.misses + ' misses.',
    '',
    operations(result),
    '',
    ...(result.provider === 'openai' ? [diagnostics(result), '', failures(result), ''] : []),
  ].join('\n');
}
