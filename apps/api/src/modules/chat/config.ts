import { z } from 'zod';
import {
  FakeEmbeddingProvider,
  FakeLlmProvider,
  OpenAIEmbeddingProvider,
  OpenAILlmProvider,
  retrievalDefaults,
} from '@docmind/rag';

const integer = (max: number) => z.coerce.number().int().min(1).max(max);
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const price = z.coerce.number().min(0).max(1000);
export const chatEnv = z
  .object({
    CHAT_PROVIDER: z.enum(['fake', 'openai']).default('fake'),
    CHAT_MODEL: z.string().trim().optional(),
    EMBEDDING_PROVIDER: z.enum(['fake', 'openai']).default('fake'),
    OPENAI_API_KEY: z.string().trim().optional(),
    CHAT_MAX_OUTPUT_TOKENS: integer(4096).default(retrievalDefaults.maxOutputTokens),
    CHAT_FAKE_DELAY_MS: z.coerce.number().int().min(0).max(2000).default(4),
    CHAT_VECTOR_K: integer(100).default(retrievalDefaults.vectorK),
    CHAT_KEYWORD_K: integer(100).default(retrievalDefaults.keywordK),
    CHAT_CONTEXT_CHUNKS: integer(20).default(retrievalDefaults.contextChunks),
    CHAT_CONTEXT_TOKENS: integer(16000).default(retrievalDefaults.contextTokens),
    CHAT_RRF_K: integer(1000).default(retrievalDefaults.rrfK),
    CHAT_MIN_SIMILARITY: z.coerce.number().min(-1).max(1).default(retrievalDefaults.minSimilarity),
    CHAT_HISTORY_MESSAGES: integer(50).default(retrievalDefaults.historyMessages),
    CHAT_HISTORY_TOKENS: integer(8000).default(retrievalDefaults.historyTokens),
    CHAT_REWRITE: bool.default(retrievalDefaults.rewrite),
    CHAT_INPUT_PRICE_PER_MILLION: price.default(0),
    CHAT_OUTPUT_PRICE_PER_MILLION: price.default(0),
    OPENAI_EMBEDDING_PRICE_PER_MILLION: price.default(0.02),
    CHAT_USER_REQUESTS_PER_MINUTE: integer(100).default(20),
    CHAT_WORKSPACE_CONCURRENCY: integer(16).default(2),
    CHAT_TIMEOUT_MS: integer(300_000).default(90_000),
    CHAT_ALLOW_DEBUG: bool.default(false),
  })
  .superRefine((config, ctx) => {
    if (config.CHAT_PROVIDER === 'openai' && !config.CHAT_MODEL)
      ctx.addIssue({ code: 'custom', path: ['CHAT_MODEL'], message: 'Set the OpenAI chat model.' });
    if (
      (config.CHAT_PROVIDER === 'openai' || config.EMBEDDING_PROVIDER === 'openai') &&
      !config.OPENAI_API_KEY
    )
      ctx.addIssue({
        code: 'custom',
        path: ['OPENAI_API_KEY'],
        message: 'Set the OpenAI API key.',
      });
  });

export type ChatConfig = z.output<typeof chatEnv>;
export function setupChat(c: ChatConfig) {
  const llm =
    c.CHAT_PROVIDER === 'openai'
      ? new OpenAILlmProvider(c.CHAT_MODEL!, c.OPENAI_API_KEY!)
      : new FakeLlmProvider(c.CHAT_FAKE_DELAY_MS);
  const embeddings =
    c.EMBEDDING_PROVIDER === 'openai'
      ? new OpenAIEmbeddingProvider(c.OPENAI_API_KEY!)
      : new FakeEmbeddingProvider();
  return {
    llm,
    embeddings,
    config: {
      vectorK: c.CHAT_VECTOR_K,
      keywordK: c.CHAT_KEYWORD_K,
      rrfK: c.CHAT_RRF_K,
      contextChunks: c.CHAT_CONTEXT_CHUNKS,
      contextTokens: c.CHAT_CONTEXT_TOKENS,
      minSimilarity: c.CHAT_MIN_SIMILARITY,
      historyMessages: c.CHAT_HISTORY_MESSAGES,
      historyTokens: c.CHAT_HISTORY_TOKENS,
      rewrite: c.CHAT_REWRITE,
      maxOutputTokens: c.CHAT_MAX_OUTPUT_TOKENS,
      prices: {
        embed: c.EMBEDDING_PROVIDER === 'openai' ? c.OPENAI_EMBEDDING_PRICE_PER_MILLION : 0,
        input: c.CHAT_PROVIDER === 'openai' ? c.CHAT_INPUT_PRICE_PER_MILLION : 0,
        output: c.CHAT_PROVIDER === 'openai' ? c.CHAT_OUTPUT_PRICE_PER_MILLION : 0,
      },
    },
  };
}
