import { expect, test, vi } from 'vitest';
import { OpenAILlmProvider } from '../src/llm/openai.ts';
import type { LlmRequest } from '../src/llm/provider.ts';

const req: LlmRequest = {
  purpose: 'answer',
  maxOutputTokens: 100,
  question: 'Q',
  messages: [{ role: 'user', content: 'Q' }],
};
const signal = new AbortController().signal;
const delta = 'data: {"choices":[{"delta":{"content":"A"}}]}\n\n';
const end =
  'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":1}}\n\ndata: [DONE]\n\n';
async function drain(provider: OpenAILlmProvider) {
  const out = [];
  for await (const event of provider.stream(req, signal)) out.push(event);
  return out;
}

test('retries 429, 5xx or network failure before streaming starts', async () => {
  const http = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(new Response('', { status: 429 }))
    .mockImplementation(async () => new Response(delta + end));
  const wait = vi.fn(async () => {});
  const provider = new OpenAILlmProvider('test-model', 'fixture-key', http, wait);
  await expect(drain(provider)).resolves.toEqual([
    { type: 'delta', text: 'A' },
    { type: 'usage', tokensIn: 5, tokensOut: 1 },
  ]);
  expect(http).toHaveBeenCalledTimes(3);
  expect(wait).toHaveBeenCalledTimes(2);
  http.mockClear().mockResolvedValueOnce(new Response('', { status: 503 }));
  await expect(drain(provider)).resolves.toHaveLength(2);
  expect(http).toHaveBeenCalledTimes(2);
});
test('does not retry permanent HTTP errors or interrupted responses after a delta', async () => {
  const http = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('', { status: 401 }));
  const wait = vi.fn(async () => {});
  const provider = new OpenAILlmProvider('test-model', 'fixture-key', http, wait);
  await expect(drain(provider)).rejects.toMatchObject({ status: 401 });
  http.mockResolvedValueOnce(new Response(delta));
  const iterator = provider.stream(req, signal);
  await expect(iterator.next()).resolves.toMatchObject({ value: { text: 'A' } });
  await expect(iterator.next()).rejects.toMatchObject({ category: 'network' });
  expect(wait).not.toHaveBeenCalled();
  expect(http).toHaveBeenCalledTimes(2);
});

test('streams NVIDIA answer text and usage through OpenRouter', async () => {
  const reasoning = 'data: {"choices":[{"delta":{"reasoning":"private"}}]}\n\n';
  const http = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(reasoning + delta + end));
  const model = 'nvidia/nemotron-3.5-super-vl:free';
  const provider = new OpenAILlmProvider(model, 'fixture-key', http, undefined, 'openrouter');
  await expect(drain(provider)).resolves.toEqual([
    { type: 'delta', text: 'A' },
    { type: 'usage', tokensIn: 5, tokensOut: 1 },
  ]);
  const [url, options] = http.mock.calls[0]!;
  expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
  expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer fixture-key');
  expect(JSON.parse(String(options?.body))).toEqual({
    model,
    messages: req.messages,
    temperature: 0.2,
    stream: true,
    max_tokens: 100,
    reasoning: { enabled: false, exclude: true },
    stream_options: { include_usage: true },
  });
});
