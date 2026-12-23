import { z } from 'zod';

export const retrievalDefaults = {
  vectorK: 20,
  keywordK: 20,
  contextChunks: 6,
  rrfK: 60,
  minSimilarity: 0.35,
  contextTokens: 4400,
  historyMessages: 12,
  historyTokens: 1600,
  rewrite: true,
  maxOutputTokens: 800,
  rerankCandidates: 30,
  rerankCandidateTokens: 320,
  rerankTimeoutMs: 3500,
};

export type AnswerConfig = typeof retrievalDefaults & {
  minRerankScore?: number;
  temperature?: number;
  prices: { embed: number; input: number; output: number };
};

const whole = (max: number) => z.coerce.number().int().min(1).max(max);
const bool = z.enum(['true', 'false']).transform((value) => value === 'true');
const price = z.coerce.number().min(0).max(10_000);
export const retrievalEnv = z.object({
  CHAT_VECTOR_K: whole(100).default(retrievalDefaults.vectorK),
  CHAT_KEYWORD_K: whole(100).default(retrievalDefaults.keywordK),
  CHAT_CONTEXT_CHUNKS: whole(20).default(retrievalDefaults.contextChunks),
  CHAT_CONTEXT_TOKENS: whole(16000).default(retrievalDefaults.contextTokens),
  CHAT_RRF_K: whole(1000).default(retrievalDefaults.rrfK),
  CHAT_MIN_SIMILARITY: z.coerce.number().min(-1).max(1).default(retrievalDefaults.minSimilarity),
  CHAT_HISTORY_MESSAGES: whole(50).default(retrievalDefaults.historyMessages),
  CHAT_HISTORY_TOKENS: whole(8000).default(retrievalDefaults.historyTokens),
  CHAT_REWRITE: bool.default(retrievalDefaults.rewrite),
  CHAT_MAX_OUTPUT_TOKENS: whole(4096).default(retrievalDefaults.maxOutputTokens),
  RERANKER: z.enum(['none', 'llm', 'cohere', 'fake']).default('none'),
  RERANK_CANDIDATES: whole(100).default(retrievalDefaults.rerankCandidates),
  RERANK_CANDIDATE_TOKENS: whole(1024).default(retrievalDefaults.rerankCandidateTokens),
  RERANK_TIMEOUT_MS: whole(60_000).default(retrievalDefaults.rerankTimeoutMs),
  RERANK_MIN_SCORE: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.coerce.number().min(0).max(10).optional(),
  ),
  COHERE_API_KEY: z.string().trim().optional(),
  COHERE_RERANK_MODEL: z.string().trim().optional(),
  COHERE_RERANK_PRICE_PER_THOUSAND: price.default(0),
});
export function retrievalConfig(
  env: z.output<typeof retrievalEnv>,
  prices: AnswerConfig['prices'],
): AnswerConfig {
  return {
    vectorK: env.CHAT_VECTOR_K,
    keywordK: env.CHAT_KEYWORD_K,
    contextChunks: env.CHAT_CONTEXT_CHUNKS,
    rrfK: env.CHAT_RRF_K,
    minSimilarity: env.CHAT_MIN_SIMILARITY,
    contextTokens: env.CHAT_CONTEXT_TOKENS,
    historyMessages: env.CHAT_HISTORY_MESSAGES,
    historyTokens: env.CHAT_HISTORY_TOKENS,
    rewrite: env.CHAT_REWRITE,
    maxOutputTokens: env.CHAT_MAX_OUTPUT_TOKENS,
    rerankCandidates: env.RERANK_CANDIDATES,
    rerankCandidateTokens: env.RERANK_CANDIDATE_TOKENS,
    rerankTimeoutMs: env.RERANK_TIMEOUT_MS,
    minRerankScore: env.RERANK_MIN_SCORE,
    prices,
  };
}
