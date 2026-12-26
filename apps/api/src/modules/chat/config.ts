import { z } from 'zod';
import {
  createEmbeddingProvider,
  embeddingEnv,
  embeddingPrice,
  FakeLlmProvider,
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
    CHAT_PROVIDER: z.enum(['fake', 'openai', 'openrouter']).default('fake'),
    CHAT_MODEL: z.string().trim().optional(),
    ...embeddingEnv,
    ...retrievalEnv.shape,
    CHAT_FAKE_DELAY_MS: z.coerce.number().int().min(0).max(2000).default(4),
    CHAT_INPUT_PRICE_PER_MILLION: price.default(0),
    CHAT_OUTPUT_PRICE_PER_MILLION: price.default(0),
    CHAT_USER_REQUESTS_PER_MINUTE: integer(100).default(20),
    CHAT_WORKSPACE_CONCURRENCY: integer(16).default(2),
    CHAT_TIMEOUT_MS: integer(300_000).default(90_000),
    CHAT_ALLOW_DEBUG: bool.default(false),
  })
  .superRefine((config, ctx) => {
    if (config.RERANKER === 'llm' && config.CHAT_PROVIDER === 'fake')
      ctx.addIssue({
        code: 'custom',
        path: ['RERANKER'],
        message: 'LLM reranking requires a real chat provider.',
      });
    if (config.RERANKER === 'cohere' && (!config.COHERE_API_KEY || !config.COHERE_RERANK_MODEL))
      ctx.addIssue({
        code: 'custom',
        path: ['COHERE_RERANK_MODEL'],
        message: 'Set the Cohere rerank model and key.',
      });
    if (config.CHAT_PROVIDER !== 'fake' && !config.CHAT_MODEL)
      ctx.addIssue({ code: 'custom', path: ['CHAT_MODEL'], message: 'Set the chat model.' });
    if (
      (config.CHAT_PROVIDER === 'openrouter' || config.EMBEDDING_PROVIDER === 'openrouter') &&
      !config.OPENROUTER_API_KEY
    )
      ctx.addIssue({
        code: 'custom',
        path: ['OPENROUTER_API_KEY'],
        message: 'Set the OpenRouter API key.',
      });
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
      : c.CHAT_PROVIDER === 'openrouter'
        ? new OpenAILlmProvider(
            c.CHAT_MODEL!,
            c.OPENROUTER_API_KEY!,
            undefined,
            undefined,
            'openrouter',
          )
        : new FakeLlmProvider(c.CHAT_FAKE_DELAY_MS);
  const embeddings = createEmbeddingProvider(c, 'query');
  const prices = {
    embed: embeddingPrice(c),
    input:
      c.CHAT_PROVIDER !== 'fake' && !llm.model.endsWith(':free')
        ? c.CHAT_INPUT_PRICE_PER_MILLION
        : 0,
    output:
      c.CHAT_PROVIDER !== 'fake' && !llm.model.endsWith(':free')
        ? c.CHAT_OUTPUT_PRICE_PER_MILLION
        : 0,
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
