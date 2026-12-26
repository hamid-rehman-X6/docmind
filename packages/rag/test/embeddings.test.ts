import { randomBytes } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { FakeEmbeddingProvider, OpenAIEmbeddingProvider } from '../src/index.ts';

const credential = randomBytes(20).toString('hex');
const vectors = (count = 1, dimensions = 1536) =>
  Response.json({
    data: Array.from({ length: count }, (_, index) => ({
      index,
      embedding: Array(dimensions).fill(index + 1),
    })).reverse(),
    usage: { total_tokens: count * 2 },
  });

test('batches requests, preserves input order and sums service token usage', async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(vectors(2))
    .mockResolvedValueOnce(vectors());
  const provider = new OpenAIEmbeddingProvider(credential, 2, send);
  const result = await provider.embed(['A', 'B', 'C']);
  expect(result.totalTokens).toBe(6);
  expect(result.vectors.map((vector) => vector[0])).toEqual([1, 2, 1]);
  expect(send.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).input)).toEqual([
    ['A', 'B'],
    ['C'],
  ]);
});

test('backs off on network, 429 and 5xx failures and honors Retry-After', async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '3' } }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(vectors());
  const wait = vi.fn(async () => {});
  await expect(
    new OpenAIEmbeddingProvider(credential, 64, send, wait).embed(['one']),
  ).resolves.toMatchObject({ totalTokens: 2 });
  expect(wait).toHaveBeenNthCalledWith(1, 3000, undefined);
  expect(wait.mock.calls).toHaveLength(2);
  const network = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(vectors());
  await new OpenAIEmbeddingProvider(credential, 64, network, wait).embed(['one']);
  expect(network).toHaveBeenCalledTimes(2);
});

test('never retries bad requests or malformed dimensions', async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 400 }))
    .mockResolvedValueOnce(vectors(1, 2));
  const wait = vi.fn(async () => {});
  const provider = new OpenAIEmbeddingProvider(credential, 64, send, wait);
  await expect(provider.embed(['one'])).rejects.toMatchObject({ code: 'embeddingRequest' });
  await expect(provider.embed(['two'])).rejects.toMatchObject({ code: 'dimensions' });
  expect(send).toHaveBeenCalledTimes(2);
  expect(wait).not.toHaveBeenCalled();
});

test('fake embeddings are normalized and deterministic', async () => {
  const provider = new FakeEmbeddingProvider();
  const result = await provider.embed(['sample text']);
  expect(await provider.embed(['sample text'])).toEqual(result);
  expect(result.vectors[0]).toHaveLength(1536);
  expect(result.vectors[0]?.reduce((sum, value) => sum + value ** 2, 0)).toBeCloseTo(1, 10);
});

test.each(['query', 'passage'] as const)(
  'sends NVIDIA %s embeddings through OpenRouter',
  async (inputType) => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(vectors());
    const model = 'nvidia/nemotron-3.5-embed-8b:free';
    const provider = new OpenAIEmbeddingProvider(credential, 64, send, undefined, {
      model,
      inputType,
    });
    const result = await provider.embed(['Sample document']);
    expect(provider.model).toBe(model);
    expect(result.vectors[0]).toHaveLength(1536);
    const [url, options] = send.mock.calls[0]!;
    expect(url).toBe('https://openrouter.ai/api/v1/embeddings');
    expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer ' + credential);
    expect(JSON.parse(String(options?.body))).toEqual({
      model,
      input: ['Sample document'],
      dimensions: 1536,
      encoding_format: 'float',
      input_type: inputType,
    });
  },
);
