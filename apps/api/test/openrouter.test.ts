import { expect, test } from 'vitest';
import { readWorkerConfig } from '../../worker/src/config.ts';
import { chatEnv, setupChat } from '../src/modules/chat/config.ts';
import { createEmbeddingProvider } from '@docmind/rag';

const config = {
  CHAT_PROVIDER: 'openrouter',
  CHAT_MODEL: 'nvidia/nemotron-3.5-super-vl:free',
  EMBEDDING_PROVIDER: 'openrouter',
  EMBEDDING_MODEL: 'nvidia/nemotron-3.5-embed-8b:free',
  OPENROUTER_API_KEY: 'fixture-openrouter-key',
  DATABASE_URL: 'postgresql://localhost/docmind',
  REDIS_URL: 'redis://localhost:6379',
  S3_BUCKET: 'docmind-fixture',
};

test('selects the NVIDIA chat model and one matching embedding index for API and worker', () => {
  const api = setupChat(chatEnv.parse(config));
  const worker = createEmbeddingProvider(readWorkerConfig(config), 'passage');

  expect(api.llm.model).toBe(config.CHAT_MODEL);
  expect(api.embeddings.model).toBe(config.EMBEDDING_MODEL);
  expect(worker.model).toBe(api.embeddings.model);
  expect(worker.dimensions).toBe(api.embeddings.dimensions);
});

test('requires only the OpenRouter key when both providers use OpenRouter', () => {
  const empty = { ...config, OPENROUTER_API_KEY: '' };
  const api = chatEnv.safeParse(empty);
  expect(api.success).toBe(false);
  if (!api.success)
    expect(api.error.issues.map((issue) => issue.path)).toEqual([['OPENROUTER_API_KEY']]);
  expect(() => readWorkerConfig(empty)).toThrow(
    'Invalid worker configuration (OPENROUTER_API_KEY)',
  );
});
