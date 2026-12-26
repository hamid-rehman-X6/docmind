import { z } from 'zod';
import { FakeEmbeddingProvider } from './fake.ts';
import { OpenAIEmbeddingProvider } from './openai.ts';

export const nemotronEmbeddingModel = 'nvidia/nemotron-3.5-embed-8b:free';
export const embeddingEnv = {
  EMBEDDING_PROVIDER: z.enum(['fake', 'openai', 'openrouter']).default('fake'),
  EMBEDDING_MODEL: z.literal(nemotronEmbeddingModel).optional(),
  OPENAI_API_KEY: z.string().trim().optional(),
  OPENROUTER_API_KEY: z.string().trim().optional(),
  OPENAI_EMBEDDING_PRICE_PER_MILLION: z.coerce.number().finite().min(0).max(1000).default(0.02),
};

type EmbeddingConfig = z.output<z.ZodObject<typeof embeddingEnv>>;

export function createEmbeddingProvider(
  config: EmbeddingConfig,
  inputType: 'query' | 'passage',
  batchSize?: number,
) {
  switch (config.EMBEDDING_PROVIDER) {
    case 'openai':
      return new OpenAIEmbeddingProvider(config.OPENAI_API_KEY!, batchSize);
    case 'openrouter':
      return new OpenAIEmbeddingProvider(
        config.OPENROUTER_API_KEY!,
        batchSize,
        undefined,
        undefined,
        {
          model: config.EMBEDDING_MODEL ?? nemotronEmbeddingModel,
          inputType,
        },
      );
    case 'fake':
      return new FakeEmbeddingProvider();
  }
}

export function embeddingPrice(config: EmbeddingConfig) {
  return config.EMBEDDING_PROVIDER === 'openai' ? config.OPENAI_EMBEDDING_PRICE_PER_MILLION : 0;
}
