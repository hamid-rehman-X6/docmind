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
import { isRelevant, reciprocalRankFusion, type KeywordHit, type VectorHit } from './retrieval.ts';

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
  operation: 'embed' | 'chat';
  detail: 'query' | 'rewrite' | 'answer';
  model: string;
  latencyMs: number;
  costUsd: string;
};
type Debug = {
  timings: Record<string, number>;
  candidates: { chunkId: string; score: number; similarity?: number; rank?: number }[];
};
type Result = TokenUsage & {
  content: string;
  citations: AnswerCitation[];
  status: 'complete' | 'stopped' | 'error';
  model: string | null;
  latencyMs: number;
  retrievalDebug: Debug;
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
  input: { question: string; searchQuestion?: string; messageId: string; signal: AbortSignal },
  deps: AnswerDeps,
): AsyncGenerator<AnswerEvent, Result> {
  const { signal, messageId, question } = input;
  const { config, now, llm, embeddings } = deps;
  const started = now();
  const debug: Debug = { timings: {}, candidates: [] };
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
              buildRewritePrompt(query, history),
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
        }
      }
    }
    signal.throwIfAborted();
    const embedded = await timed('embed', () => embeddings.embed([query], signal));
    await record(
      'query',
      embeddings.model,
      { tokensIn: embedded.totalTokens, tokensOut: 0 },
      [config.prices.embed, 0],
      debug.timings.embed!,
    );
    validateEmbeddings(embedded, 1, embeddingDimensions);
    signal.throwIfAborted();
    const [vectors, keywords] = await Promise.all([
      timed('vector', () => deps.vectors(embedded.vectors[0]!, config.vectorK)),
      timed('keyword', () => deps.keywords(query, config.keywordK)),
    ]);
    const packed = await timed('pack', async () => {
      const fused = reciprocalRankFusion(vectors, keywords, config.rrfK);
      debug.candidates = fused.map(({ chunk, ...scores }) => ({ chunkId: chunk.id, ...scores }));
      return buildAnswerPrompt(
        question,
        isRelevant(vectors, keywords, config.minSimilarity)
          ? fused.slice(0, config.contextChunks).map(({ chunk }) => chunk)
          : [],
        config.contextTokens,
        config.maxOutputTokens,
        query === question ? undefined : query,
      );
    });
    sources = packed.sources;
    signal.throwIfAborted();
    if (!sources.length) {
      content = notFoundAnswer;
      yield { event: 'token', data: { text: content } };
    } else {
      model = llm.model;
      const generationStart = now();
      let reported: TokenUsage | undefined;
      try {
        for await (const item of llm.stream(packed.request, signal)) {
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
    if (sources.length && !clean.citations.length) deps.log('answer_missing_citations');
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
