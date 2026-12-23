import { z } from 'zod';
import {
  FakeEmbeddingProvider,
  FakeLlmProvider,
  OpenAIEmbeddingProvider,
  OpenAILlmProvider,
  fakeReranker,
  cohereReranker,
  llmReranker,
  retrievalConfig,
  retrievalEnv,
  type EmbeddingProvider,
  type LlmProvider,
  type LlmEvent,
  type Reranker,
  type RerankUsage,
  type TokenUsage,
} from '@docmind/rag';
import { cacheKey, type DiskCache } from './cache.ts';

const price = z.coerce.number().min(0).max(10_000);
const settings = retrievalEnv.extend({
  OPENAI_API_KEY: z.string().trim().optional(),
  CHAT_MODEL: z.string().trim().optional(),
  JUDGE_MODEL: z.string().trim().optional(),
  CHAT_INPUT_PRICE_PER_MILLION: price.default(0),
  CHAT_OUTPUT_PRICE_PER_MILLION: price.default(0),
  JUDGE_INPUT_PRICE_PER_MILLION: price.default(0),
  JUDGE_OUTPUT_PRICE_PER_MILLION: price.default(0),
  OPENAI_EMBEDDING_PRICE_PER_MILLION: price.default(0.02),
});
export type ProviderKind = 'openai' | 'fake';
export function makeProviders(kind: ProviderKind, cache: DiskCache) {
  const parsed = settings.safeParse(process.env);
  if (!parsed.success) throw new Error('Check the evaluation retrieval and model configuration.');
  const env = parsed.data;
  const real = kind === 'openai';
  if (real && (!env.OPENAI_API_KEY || !env.CHAT_MODEL || !env.JUDGE_MODEL))
    throw new Error('Set OPENAI_API_KEY, CHAT_MODEL and JUDGE_MODEL in .env for a live run.');
  const costs = {
    embed: real ? env.OPENAI_EMBEDDING_PRICE_PER_MILLION : 0,
    input: real ? env.CHAT_INPUT_PRICE_PER_MILLION : 0,
    output: real ? env.CHAT_OUTPUT_PRICE_PER_MILLION : 0,
  };
  const judgeRates: [number, number] = [
    env.JUDGE_INPUT_PRICE_PER_MILLION,
    env.JUDGE_OUTPUT_PRICE_PER_MILLION,
  ];
  const spend = { usd: 0, tokensIn: 0, tokensOut: 0 };
  function bill({ tokensIn, tokensOut }: TokenUsage, rates: [number, number]) {
    spend.usd += (tokensIn * rates[0] + tokensOut * rates[1]) / 1_000_000;
    spend.tokensIn += tokensIn;
    spend.tokensOut += tokensOut;
  }
  const embeddingModel = real
    ? new OpenAIEmbeddingProvider(env.OPENAI_API_KEY!)
    : new FakeEmbeddingProvider();
  const embeddings: EmbeddingProvider = {
    model: embeddingModel.model,
    dimensions: embeddingModel.dimensions,
    embed: (texts, signal) =>
      cache.get(cacheKey(kind, embeddingModel.model, ['embed', texts]), async () => {
        const result = await embeddingModel.embed(texts, signal);
        bill({ tokensIn: result.totalTokens, tokensOut: 0 }, [costs.embed, 0]);
        return result;
      }),
  };
  function cachedLlm(provider: LlmProvider, rates: [number, number]): LlmProvider {
    return {
      model: provider.model,
      complete: (request, signal) =>
        cache.get(cacheKey(kind, provider.model, ['complete', request]), async () => {
          const result = await provider.complete(request, signal);
          bill(result, rates);
          return result;
        }),
      async *stream(request, signal) {
        const events = await cache.get(
          cacheKey(kind, provider.model, ['stream', request]),
          async () => {
            const values: LlmEvent[] = [];
            for await (const event of provider.stream(request, signal)) {
              if (event.type === 'usage') bill(event, rates);
              values.push(event);
            }
            return values;
          },
        );
        for (const event of events) {
          signal.throwIfAborted();
          yield event;
        }
      },
    };
  }
  const answerModel = real
    ? new OpenAILlmProvider(env.CHAT_MODEL!, env.OPENAI_API_KEY!)
    : new FakeLlmProvider(0);
  const llm = cachedLlm(answerModel, [costs.input, costs.output]);
  const judge = real
    ? cachedLlm(new OpenAILlmProvider(env.JUDGE_MODEL!, env.OPENAI_API_KEY!), judgeRates)
    : undefined;
  if (real && env.RERANKER === 'cohere' && (!env.COHERE_API_KEY || !env.COHERE_RERANK_MODEL))
    throw new Error('Set COHERE_API_KEY and COHERE_RERANK_MODEL for Cohere eval reranking.');
  const rerankModel =
    !real || env.RERANKER === 'fake'
      ? fakeReranker
      : env.RERANKER === 'cohere'
        ? cohereReranker(
            env.COHERE_RERANK_MODEL!,
            env.COHERE_API_KEY!,
            env.RERANK_CANDIDATE_TOKENS,
            env.COHERE_RERANK_PRICE_PER_THOUSAND,
          )
        : llmReranker(answerModel, env.RERANK_CANDIDATE_TOKENS, costs.input, costs.output);
  const reranker: Reranker = {
    name: rerankModel.name,
    async rerank(query, candidates, topN, signal, account) {
      const billed: RerankUsage[] = [];
      let cached;
      try {
        // Position mapping keeps cache hits stable across fresh databases with different UUIDs.
        const inputs = candidates.map(({ text, metadata }, i) => ({
          chunkId: String(i),
          text,
          metadata,
        }));
        cached = await cache.get(
          cacheKey(kind, rerankModel.name, [
            'rerank',
            env.RERANK_CANDIDATE_TOKENS,
            costs,
            env.COHERE_RERANK_PRICE_PER_THOUSAND,
            query,
            inputs,
            topN,
          ]),
          async () => {
            const rows = await rerankModel.rerank(query, inputs, topN, signal, async (usage) => {
              billed.push(usage);
              spend.usd += usage.costUsd;
              spend.tokensIn += usage.tokensIn;
              spend.tokensOut += usage.tokensOut;
            });
            return { rows, billed };
          },
        );
      } catch (error) {
        for (const usage of billed) await account?.(usage);
        throw error;
      }
      for (const usage of cached.billed) await account?.(usage);
      return cached.rows.map((row) => ({
        ...row,
        chunkId: candidates[Number(row.chunkId)]?.chunkId ?? '',
      }));
    },
  };
  return {
    embeddings,
    llm,
    judge,
    reranker,
    judgeRates,
    spend,
    config: { ...retrievalConfig(env, costs), temperature: 0 },
  };
}
