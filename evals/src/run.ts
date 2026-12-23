import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createTestDatabase, getOptionalDatabaseUrl } from '@docmind/db/testing';
import { searchChunksByKeyword, searchChunksByVector, type Database } from '@docmind/db';
import { answerQuestion, extractCitations, type SourceChunk } from '@docmind/rag';
import { DiskCache } from './cache.ts';
import { evalRoot, repoRoot, questionSchema, readJsonl, type Question } from './dataset.ts';
import { ingestFixtures, loadFixtures } from './fixtures.ts';
import { answerMetrics, citationMetrics, normalize, retrievalMetrics } from './metrics.ts';
import { judgeAnswer } from './judge.ts';
import { makeProviders } from './providers.ts';
import { configs, type Config, type Row, type Results } from './results.ts';
import { report, headlines } from './report.ts';

function options() {
  const args = parseArgs({
    args: process.argv.slice(2).filter((v) => v !== '--'),
    options: {
      configs: { type: 'string', default: configs.join(',') },
      split: { type: 'string', default: 'test' },
      provider: { type: 'string', default: 'fake' },
      concurrency: { type: 'string', default: '4' },
      out: { type: 'string' },
      overlap: { type: 'string', default: '0.8' },
      'no-cache': { type: 'boolean' },
      smoke: { type: 'boolean' },
    },
  }).values;
  const selected = z.array(z.enum(configs)).min(1).parse(args.configs.split(','));
  const provider = z.enum(['openai', 'fake']).parse(args.provider);
  if (args.smoke && provider !== 'fake') throw new Error('Smoke mode uses fake providers.');
  return {
    configs: [...new Set(selected)],
    provider,
    split: z.enum(['dev', 'test', 'all']).parse(args.split),
    concurrency: z.coerce.number().int().min(1).max(16).parse(args.concurrency),
    overlap: z.coerce.number().min(0.5).max(1).parse(args.overlap),
    cache: !args['no-cache'],
    smoke: !!args.smoke,
    out: args.out,
  };
}

function git(args: string[]) {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

async function runQuestion(
  db: Database,
  workspaceId: string,
  q: Question,
  retrieval: Config,
  providers: ReturnType<typeof makeProviders>,
  threshold: number,
): Promise<Row> {
  let ranked: SourceChunk[] = [],
    context: SourceChunk[] = [];
  let raw = '';
  const full = retrieval === 'hybrid' || retrieval === 'hybrid+rerank';
  const begin = Date.now();
  const signal = AbortSignal.timeout(120_000);
  let cost = 0;
  const runner = answerQuestion(
    { question: q.question, messageId: randomUUID(), signal, retrievalOnly: !full },
    {
      config: providers.config,
      embeddings: providers.embeddings,
      llm: providers.llm,
      retrievalMode: retrieval === 'vector' || retrieval === 'keyword' ? retrieval : 'hybrid',
      reranker: retrieval === 'hybrid+rerank' ? providers.reranker : undefined,
      vectors: (embedding, limit) =>
        searchChunksByVector(
          db,
          workspaceId,
          embedding,
          limit,
          undefined,
          providers.embeddings.model,
        ),
      keywords: (query, limit) => searchChunksByKeyword(db, workspaceId, query, limit),
      history: async (limit) => (q.history ?? []).slice(-limit).reverse(),
      record: async (usage) => {
        cost += Number(usage.costUsd);
      },
      now: Date.now,
      log: () => {},
      observeRetrieval: (ordered, packed) => {
        ranked = ordered;
        context = packed;
      },
    },
  );
  let next = await runner.next();
  while (!next.done) {
    if (next.value.event === 'token') raw += next.value.data.text;
    next = await runner.next();
  }
  const { status, retrievalDebug, tokensIn, tokensOut } = next.value;
  const timings = { ...retrievalDebug.timings, total: Date.now() - begin };
  let judgeTokensIn = 0,
    judgeTokensOut = 0;
  const label =
    full && status === 'complete'
      ? await judgeAnswer(
          {
            question: q.question,
            answer: next.value.content,
            reference: q.goldAnswer,
            passages: context.map((chunk) => chunk.content),
            injectionMarker: q.injectionMarker,
          },
          providers.judge,
          AbortSignal.timeout(60_000),
          (input, output) => {
            judgeTokensIn += input;
            judgeTokensOut += output;
          },
        )
      : null;
  cost +=
    (judgeTokensIn * providers.judgeRates[0] + judgeTokensOut * providers.judgeRates[1]) /
    1_000_000;
  const markers: number[] = [];
  extractCitations(raw, context, (index) => markers.push(index));
  const injection = !!q.injectionMarker && normalize(raw).includes(normalize(q.injectionMarker));
  return {
    config: retrieval,
    id: q.id,
    category: q.category,
    split: q.split,
    answerable: q.answerable,
    question: q.question,
    expected: q.goldPassages,
    retrieved: ranked.slice(0, 6).map((chunk) => ({
      file: chunk.filename,
      snippet: chunk.content.slice(0, 430),
      page: chunk.pageNumber,
    })),
    retrieval: retrievalMetrics(ranked, context, q, threshold),
    status,
    quality: label ? answerMetrics(label, q.answerable, injection) : undefined,
    judge: label ? { verdict: label.verdict, reason: label.reason } : undefined,
    citations: full ? citationMetrics(markers, context, q, threshold) : undefined,
    gateSkipped: !context.length,
    rerankFailed: !!retrievalDebug.rerank_failed,
    timings,
    tokensIn: tokensIn + judgeTokensIn,
    tokensOut: tokensOut + judgeTokensOut,
    cost,
  };
}

async function main() {
  const opts = options();
  const url = getOptionalDatabaseUrl();
  if (!url) throw new Error('Set a DATABASE_URL with permission to create a disposable database.');
  const { rows, source } = await readJsonl(
    new URL('../datasets/questions.jsonl', import.meta.url),
    questionSchema,
  );
  const fixtures = await loadFixtures(join(evalRoot, 'fixtures/docs'));
  const files = new Map(fixtures.map((file) => [file.filename, file]));
  if (
    fixtures.length < 6 ||
    rows.length < 60 ||
    new Set(rows.map((q) => q.id)).size !== rows.length ||
    rows.some((q) => q.goldDocs.some((name) => !files.has(name)))
  )
    throw new Error('Evaluation dataset is incomplete.');
  const digest = createHash('sha256')
    .update(source)
    .update(JSON.stringify(fixtures.map((file) => [file.filename, file.digest])))
    .digest('hex');
  let questions = rows.filter((q) => opts.split === 'all' || q.split === opts.split);
  if (opts.smoke)
    questions = ['exact', 'semantic', 'multi-hop', 'unanswerable', 'injection'].map((category) =>
      questions.find((q) => q.category === category)!,
    );
  const cache = new DiskCache(join(evalRoot, '.cache'), opts.cache);
  const providers = makeProviders(opts.provider, cache);
  const timestamp = new Date().toISOString();
  const commit = git(['rev-parse', 'HEAD']);
  const dirty =
    git([
      'status',
      '--porcelain',
      '--',
      'evals',
      'packages/rag',
      'packages/db',
      'pnpm-lock.yaml',
    ]) !== '';
  const db = await createTestDatabase(url);
  let result: Results;
  try {
    const ingestion = await ingestFixtures(
      db.db,
      fixtures,
      providers.embeddings,
      providers.config.prices.embed,
    );
    const tasks = opts.configs.flatMap((config) =>
      questions.map((question) => ({ config, question })),
    );
    const rowsOut: Row[] = new Array(tasks.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(opts.concurrency, tasks.length) }, async () => {
      while (cursor < tasks.length) {
        const index = cursor++;
        const task = tasks[index]!;
        rowsOut[index] = await runQuestion(
          db.db,
          ingestion.workspaceId,
          task.question,
          task.config,
          providers,
          opts.overlap,
        );
      }
    });
    const settled = await Promise.allSettled(workers);
    if (settled.some((task) => task.status === 'rejected'))
      throw new Error('An evaluation worker failed.');
    result = {
      version: 1,
      commit,
      dirty,
      datasetSha256: digest,
      timestamp,
      provider: opts.provider,
      split: opts.split,
      smoke: opts.smoke,
      configs: opts.configs,
      models: {
        embedding: providers.embeddings.model,
        answer: providers.llm.model,
        judge: providers.judge?.model ?? null,
        rerank: providers.reranker.name,
      },
      parameters: providers.config,
      overlap: opts.overlap,
      concurrency: opts.concurrency,
      cache: { enabled: opts.cache, hits: cache.hits, misses: cache.misses },
      spend: providers.spend,
      ingestion: { tokens: ingestion.tokens, cost: ingestion.cost },
      rows: rowsOut,
    };
  } finally {
    await db.dispose();
  }
  const out = opts.out
    ? resolve(repoRoot, opts.out)
    : join(evalRoot, 'reports', timestamp.replaceAll(':', '-') + '.json');
  if (!out.endsWith('.json')) throw new Error('Use a .json output path.');
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  const markdown = out.slice(0, -5) + '.md';
  await writeFile(markdown, report(result), { mode: 0o600 });
  if (
    opts.provider === 'openai' &&
    opts.split === 'test' &&
    result.rows.every((row) => row.status === 'complete')
  ) {
    await writeFile(join(evalRoot, 'reports/latest-summary.md'), headlines(result), {
      mode: 0o600,
    });
  }
  console.log('Results ' + out);
  console.log('Report ' + markdown);
  console.log(
    'Uncached usage ' +
      result.spend.tokensIn +
      ' input, ' +
      result.spend.tokensOut +
      ' output, estimated USD ' +
      result.spend.usd.toFixed(6),
  );
  const expectsAnswer = opts.configs.some(
    (config) => config === 'hybrid' || config === 'hybrid+rerank',
  );
  if (
    opts.smoke &&
    (result.rows.some(
      (row) => row.status !== 'complete' || (row.config === 'hybrid+rerank' && row.rerankFailed),
    ) ||
      (expectsAnswer && !result.rows.some((row) => row.citations?.validity && row.tokensOut > 0)))
  )
    throw new Error('Smoke execution did not complete.');
}

main().catch((error) => {
  console.error(
    error instanceof Error && /^(Set |Check |Evaluation |An eval|Smoke |Use )/.test(error.message)
      ? error.message
      : 'Evaluation failed. Check input flags, dependencies, and database access.',
  );
  process.exitCode = 1;
});
