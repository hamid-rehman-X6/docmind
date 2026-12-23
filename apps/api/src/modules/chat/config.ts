import { z } from 'zod';
import {
  FakeEmbeddingProvider,
  FakeLlmProvider,
  OpenAIEmbeddingProvider,
  OpenAILlmProvider,
  retrievalEnv,
  retrievalConfig,
  llmReranker,
  cohereReranker,
  fakeReranker,
  noReranker,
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
    ...retrievalEnv.shape,
    CHAT_FAKE_DELAY_MS: z.coerce.number().int().min(0).max(2000).default(4),
    CHAT_INPUT_PRICE_PER_MILLION: price.default(0),
    CHAT_OUTPUT_PRICE_PER_MILLION: price.default(0),
    OPENAI_EMBEDDING_PRICE_PER_MILLION: price.default(0.02),
    CHAT_USER_REQUESTS_PER_MINUTE: integer(100).default(20),
    CHAT_WORKSPACE_CONCURRENCY: integer(16).default(2),
    CHAT_TIMEOUT_MS: integer(300_000).default(90_000),
    CHAT_ALLOW_DEBUG: bool.default(false),
  })
  .superRefine((config, ctx) => {
    if (config.RERANKER === 'llm' && config.CHAT_PROVIDER !== 'openai')
      ctx.addIssue({
        code: 'custom',
        path: ['RERANKER'],
        message: 'LLM reranking requires CHAT_PROVIDER=openai.',
      });
    if (config.RERANKER === 'cohere' && (!config.COHERE_API_KEY || !config.COHERE_RERANK_MODEL))
      ctx.addIssue({
        code: 'custom',
        path: ['COHERE_RERANK_MODEL'],
        message: 'Set the Cohere rerank model and key.',
      });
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
  const prices = {
    embed: c.EMBEDDING_PROVIDER === 'openai' ? c.OPENAI_EMBEDDING_PRICE_PER_MILLION : 0,
    input: c.CHAT_PROVIDER === 'openai' ? c.CHAT_INPUT_PRICE_PER_MILLION : 0,
    output: c.CHAT_PROVIDER === 'openai' ? c.CHAT_OUTPUT_PRICE_PER_MILLION : 0,
  };
  const reranker =
    c.RERANKER === 'llm'
      ? llmReranker(llm, c.RERANK_CANDIDATE_TOKENS, prices.input, prices.output)
      : c.RERANKER === 'cohere'
        ? cohereReranker(
            c.COHERE_RERANK_MODEL!,
            c.COHERE_API_KEY!,
            c.RERANK_CANDIDATE_TOKENS,
            c.COHERE_RERANK_PRICE_PER_THOUSAND,
          )
        : c.RERANKER === 'fake'
          ? fakeReranker
          : noReranker;
  return { llm, embeddings, reranker, config: retrievalConfig(c, prices) };
}
