import { countTokens } from '../chunking/tokenizer.ts';
import {
  embeddingDimensions,
  validateEmbeddings,
  type EmbeddingProvider,
} from '../embeddings/provider.ts';
import { estimateInput } from '../llm/fake.ts';
import { LlmError, type LlmMessage, type LlmProvider, type TokenUsage } from '../llm/provider.ts';
import { extractCitations, type AnswerCitation } from './citations.ts';
import type { AnswerConfig } from './config.ts';
import { buildAnswerPrompt, buildRewritePrompt } from './prompt.ts';
import {
  isRelevant,
  reciprocalRankFusion,
  type KeywordHit,
  type VectorHit,
  type SourceChunk,
} from './retrieval.ts';
import { rerankContext } from './rerank-context.ts';
import type { Reranker } from '../rerank/index.ts';

export const notFoundAnswer = "I couldn't find this in your documents.";
export const generationError = {
  code: 'GENERATION_FAILED',
  message: 'DocMind could not finish the answer. Please try again.',
};

export type AnswerEvent =
  | { event: 'token'; data: { text: string } }
  | { event: 'citations'; data: AnswerCitation[] }
  | { event: 'done'; data: TokenUsage & { messageId: string } }
  | { event: 'error'; data: typeof generationError };

type Usage = TokenUsage & {
  operation: 'embed' | 'chat' | 'rerank';
  detail: 'query' | 'rewrite' | 'answer' | 'rerank';
  model: string;
  latencyMs: number;
  costUsd: string;
};
export type RetrievalTrace = {
  timings: Record<string, number>;
  candidates: {
    chunkId: string;
    score: number;
    similarity?: number;
    rank?: number;
    fusedPosition?: number;
    rerankScore?: number;
    rerankPosition?: number;
    finalPosition?: number;
  }[];
  rewrittenQuery?: string;
  reranker?: string;
  embeddingModel?: string;
  chatModel?: string;
  rerank_failed?: boolean;
  gate?:
    'legacy-accepted' | 'legacy-rejected' | 'rerank-accepted' | 'rerank-rejected' | 'empty-context';
};
type Result = TokenUsage & {
  content: string;
  citations: AnswerCitation[];
  status: 'complete' | 'stopped' | 'error';
  model: string | null;
  latencyMs: number;
  retrievalDebug: RetrievalTrace;
};

export type AnswerDeps = {
  history(limit: number): Promise<{ role: string; content: string }[]>;
  vectors(embedding: number[], limit: number): Promise<VectorHit[]>;
  keywords(query: string, limit: number): Promise<KeywordHit[]>;
  record(usage: Usage): Promise<unknown>;
  now(): number;
  log(event: string): void;
  embeddings: EmbeddingProvider;
  llm: LlmProvider;
  config: AnswerConfig;
  reranker?: Reranker;
  retrievalMode?: 'vector' | 'keyword' | 'hybrid';
  observeRetrieval?: (ranked: SourceChunk[], context: SourceChunk[]) => void;
};

function packHistory(rows: Awaited<ReturnType<AnswerDeps['history']>>, limit: number) {
  const history: LlmMessage[] = [];
  for (const row of rows) {
    if (row.role !== 'user' && row.role !== 'assistant') continue;
    limit -= countTokens(row.content) + 4;
    if (limit < 0) break;
    history.push({ role: row.role, content: row.content });
  }
  return history.reverse();
}

export async function* answerQuestion(
  input: {
    question: string;
    searchQuestion?: string;
    messageId: string;
    signal: AbortSignal;
    retrievalOnly?: boolean;
  },
  deps: AnswerDeps,
): AsyncGenerator<AnswerEvent, Result> {
  const { signal, messageId, question } = input;
  const { config, now, llm, embeddings } = deps;
  const started = now();
  const debug: RetrievalTrace = {
    timings: {},
    candidates: [],
    embeddingModel: embeddings.model,
    chatModel: llm.model,
    reranker: deps.reranker?.name ?? 'none',
  };
  const totals = { tokensIn: 0, tokensOut: 0 };
  const timed = async <T>(name: string, run: () => Promise<T>) => {
    const start = now();
    try {
      return await run();
    } finally {
      debug.timings[name] = now() - start;
    }
  };
  const record = async (
    detail: Usage['detail'],
    model: string,
    usage: TokenUsage,
    rates: [number, number],
    latencyMs: number,
  ) => {
    totals.tokensIn += usage.tokensIn;
    totals.tokensOut += usage.tokensOut;
    await deps.record({
      ...usage,
      operation: detail === 'query' ? 'embed' : 'chat',
      detail,
      model,
      latencyMs,
      costUsd: ((usage.tokensIn * rates[0] + usage.tokensOut * rates[1]) / 1_000_000).toFixed(9),
    });
  };
  const chatPrices: [number, number] = [config.prices.input, config.prices.output];
  let content = '';
  let sources: ReturnType<typeof buildAnswerPrompt>['sources'] = [];
  let model: string | null = null;
  let status: Result['status'] = 'complete';
  try {
    signal.throwIfAborted();
    let query = input.searchQuestion ?? question;
    if (config.rewrite) {
      const history = packHistory(
        await timed('history', () => deps.history(config.historyMessages)),
        config.historyTokens,
      );
      if (history.length) {
        signal.throwIfAborted();
        const rewritten = await timed('rewrite', async () => {
          try {
            return await llm.complete(
              { ...buildRewritePrompt(query, history), temperature: config.temperature },
              AbortSignal.any([signal, AbortSignal.timeout(4500)]),
            );
          } catch {
            signal.throwIfAborted();
            deps.log('rewrite_failed');
            return undefined;
          }
        });
        if (rewritten) {
          await record(
            'rewrite',
            llm.model,
            { tokensIn: rewritten.tokensIn, tokensOut: rewritten.tokensOut },
            chatPrices,
            debug.timings.rewrite!,
          );
          query = rewritten.text.trim().slice(0, 8000) || query;
          debug.rewrittenQuery = query.slice(0, 480);
        }
      }
    }
    signal.throwIfAborted();
    const mode = deps.retrievalMode ?? 'hybrid';
    const embedded =
      mode === 'keyword'
        ? undefined
        : await timed('embed', () => embeddings.embed([query], signal));
    if (embedded) {
      await record(
        'query',
        embeddings.model,
        { tokensIn: embedded.totalTokens, tokensOut: 0 },
        [config.prices.embed, 0],
        debug.timings.embed!,
      );
      validateEmbeddings(embedded, 1, embeddingDimensions);
    }
    signal.throwIfAborted();
    const [vectors, keywords] = await timed('retrieve', () =>
      Promise.all([
        embedded
          ? timed('vector', () => deps.vectors(embedded.vectors[0]!, config.vectorK))
          : Promise.resolve([]),
        mode !== 'vector'
          ? timed('keyword', () => deps.keywords(query, config.keywordK))
          : Promise.resolve([]),
      ]),
    );
    const fused = reciprocalRankFusion(vectors, keywords, config.rrfK);
    debug.candidates = fused.map(({ chunk, ...scores }, index) => ({
      chunkId: chunk.id,
      fusedPosition: index + 1,
      ...scores,
    }));
    const ranked = await rerankContext(
      query,
      fused.map(({ chunk }) => chunk),
      deps.reranker,
      config,
      debug,
      signal,
      deps.log,
      async (usage) => {
        totals.tokensIn += usage.tokensIn;
        totals.tokensOut += usage.tokensOut;
        await deps.record({
          ...usage,
          costUsd: usage.costUsd.toFixed(9),
          detail: 'rerank',
          operation: 'rerank',
          model: deps.reranker!.name,
        });
      },
    );
    const bestRerank = debug.candidates.find(
      ({ rerankPosition }) => rerankPosition === 1,
    )?.rerankScore;
    const useScore = bestRerank !== undefined && config.minRerankScore !== undefined;
    const relevant = useScore
      ? bestRerank >= config.minRerankScore!
      : isRelevant(vectors, keywords, config.minSimilarity);
    debug.gate = useScore
      ? relevant
        ? 'rerank-accepted'
        : 'rerank-rejected'
      : relevant
        ? 'legacy-accepted'
        : 'legacy-rejected';
    const packed = await timed('pack', async () =>
      buildAnswerPrompt(
        question,
        relevant ? ranked.slice(0, config.contextChunks) : [],
        config.contextTokens,
        config.maxOutputTokens,
        query === question ? undefined : query,
      ),
    );
    sources = packed.sources;
    if (relevant && !sources.length) debug.gate = 'empty-context';
    const positions = new Map(sources.map((chunk, index) => [chunk.id, index + 1]));
    for (const candidate of debug.candidates)
      candidate.finalPosition = positions.get(candidate.chunkId);
    deps.observeRetrieval?.(ranked, sources);
    signal.throwIfAborted();
    if (input.retrievalOnly) {
      // The evaluation harness uses the same retrieval path without a generation call.
    } else if (!sources.length) {
      content = notFoundAnswer;
      yield { event: 'token', data: { text: content } };
    } else {
      model = llm.model;
      const generationStart = now();
      let reported: TokenUsage | undefined;
      try {
        for await (const item of llm.stream(
          { ...packed.request, temperature: config.temperature },
          signal,
        )) {
          if (item.type === 'usage') {
            reported = { tokensIn: item.tokensIn, tokensOut: item.tokensOut };
          } else {
            content += item.text;
            yield { event: 'token', data: { text: item.text } };
          }
        }
      } finally {
        debug.timings.generate = now() - generationStart;
        if (reported || content || signal.aborted) {
          await record(
            'answer',
            model,
            reported ?? {
              tokensIn: estimateInput(packed.request),
              tokensOut: countTokens(content),
            },
            chatPrices,
            debug.timings.generate,
          );
        }
      }
    }
    signal.throwIfAborted();
  } catch (error) {
    if (signal.aborted && signal.reason?.name !== 'TimeoutError') status = 'stopped';
    else {
      status = 'error';
      deps.log(
        error instanceof LlmError
          ? 'generation_' + error.category + (error.status ? '_' + error.status : '')
          : 'generation_failed',
      );
    }
  }
  const clean = extractCitations(content, sources);
  if (status === 'complete') {
    if (!input.retrievalOnly && sources.length && !clean.citations.length)
      deps.log('answer_missing_citations');
    yield { event: 'citations', data: clean.citations };
    yield { event: 'done', data: { messageId, ...totals } };
  } else if (status === 'error') {
    yield { event: 'error', data: generationError };
  }
  return {
    ...totals,
    content: clean.text,
    citations: clean.citations,
    status,
    model,
    latencyMs: now() - started,
    retrievalDebug: debug,
  };
}
