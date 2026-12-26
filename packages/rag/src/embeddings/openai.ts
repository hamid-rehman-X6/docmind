import { setTimeout as sleep } from 'node:timers/promises';
import { openRouterApi } from '../openrouter.ts';
import { countTokens } from '../chunking/tokenizer.ts';
import { PermanentIngestionError, TransientIngestionError } from '../ingestion/errors.ts';
import {
  embeddingDimensions,
  validateEmbeddings,
  type EmbeddingProvider,
  type EmbeddingResult,
} from './provider.ts';

const maxInputTokens = 8191;
const maxRequestTokens = 300_000;
const maxAttempts = 3;
const model = 'text-embedding-3-small';

type Http = typeof fetch;
type Wait = (ms: number, signal?: AbortSignal) => Promise<unknown>;

function retryAfter(value: string | null, now: number) {
  if (!value) return 0;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.min(2_147_483_647, Math.max(0, ms)) : 0;
}

function decodeResponse(value: unknown, length: number): EmbeddingResult {
  if (
    typeof value !== 'object' ||
    !value ||
    !('data' in value) ||
    !Array.isArray(value.data) ||
    !('usage' in value) ||
    typeof value.usage !== 'object' ||
    !value.usage ||
    !('total_tokens' in value.usage) ||
    typeof value.usage.total_tokens !== 'number'
  )
    throw new PermanentIngestionError('embeddingResponse');
  const rows = value.data as unknown[];
  const ordered = new Map<number, number[]>();
  for (const row of rows) {
    if (
      typeof row !== 'object' ||
      !row ||
      !('index' in row) ||
      !Number.isInteger(row.index) ||
      typeof row.index !== 'number' ||
      row.index < 0 ||
      row.index >= length ||
      ordered.has(row.index) ||
      !('embedding' in row) ||
      !Array.isArray(row.embedding)
    )
      throw new PermanentIngestionError('embeddingResponse');
    const vector = row.embedding as unknown[];
    if (!vector.every((item): item is number => typeof item === 'number'))
      throw new PermanentIngestionError('dimensions');
    ordered.set(row.index, vector);
  }
  const result = {
    vectors: Array.from({ length }, (_input, index) => ordered.get(index) ?? []),
    totalTokens: value.usage.total_tokens,
  };
  validateEmbeddings(result, length, embeddingDimensions);
  return result;
}

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  readonly model: string;
  readonly #openRouter?: { model: string; inputType: 'query' | 'passage' };
  readonly dimensions = embeddingDimensions;
  readonly #key: string;
  readonly #batchSize: number;
  readonly #http: Http;
  readonly #wait: Wait;

  constructor(
    apiKey: string,
    batchSize = 64,
    http: Http = fetch,
    wait: Wait = (ms, signal) => sleep(ms, undefined, { signal }),
    openRouter?: { model: string; inputType: 'query' | 'passage' },
  ) {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 2048)
      throw new RangeError('Invalid embedding batch size.');
    this.#key = apiKey;
    this.#openRouter = openRouter;
    this.model = openRouter?.model ?? model;
    this.#batchSize = batchSize;
    this.#http = http;
    this.#wait = wait;
  }

  async #request(input: string[], signal?: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      let delay = 0;
      let response: Response | undefined;
      try {
        const timeout = AbortSignal.timeout(30_000);
        response = await this.#http(
          (this.#openRouter ? openRouterApi : 'https://api.openai.com/v1') + '/embeddings',
          {
            redirect: 'error',
            method: 'POST',
            headers: { authorization: `Bearer ${this.#key}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              input,
              model: this.model,
              ...(this.#openRouter ? { input_type: this.#openRouter.inputType } : {}),
              dimensions: this.dimensions,
              encoding_format: 'float',
            }),
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          },
        );
      } catch {
        signal?.throwIfAborted();
        if (attempt + 1 >= maxAttempts) throw new TransientIngestionError('embeddingNetwork');
      }
      if (response?.ok) {
        let body: unknown;
        try {
          body = await response.json();
        } catch (error) {
          signal?.throwIfAborted();
          if (error instanceof SyntaxError) throw new PermanentIngestionError('embeddingResponse');
          if (attempt + 1 >= maxAttempts) throw new TransientIngestionError('embeddingNetwork');
        }
        if (body !== undefined) return decodeResponse(body, input.length);
      } else if (response) {
        const status = response.status;
        delay = retryAfter(response.headers.get('retry-after'), Date.now());
        await response.body?.cancel().catch(() => {});
        if (status !== 429 && status < 500) throw new PermanentIngestionError('embeddingRequest');
        if (attempt + 1 >= maxAttempts) throw new TransientIngestionError('embeddingHttp', status);
      }
      await this.#wait(
        Math.max(delay, 500 * 2 ** attempt + Math.floor(Math.random() * 250)),
        signal,
      );
    }
  }

  async embed(texts: string[], signal?: AbortSignal) {
    const vectors: number[][] = [];
    let totalTokens = 0;
    let batch: string[] = [];
    let batchTokens = 0;
    const flush = async () => {
      const result = await this.#request(batch, signal);
      vectors.push(...result.vectors);
      totalTokens += result.totalTokens;
      batch = [];
      batchTokens = 0;
    };
    for (const text of texts) {
      const tokens = countTokens(text);
      if (!tokens || tokens > maxInputTokens) throw new PermanentIngestionError('embeddingLimit');
      if (batch.length >= this.#batchSize || batchTokens + tokens > maxRequestTokens) await flush();
      batch.push(text);
      batchTokens += tokens;
    }
    if (batch.length) await flush();
    return { vectors, totalTokens };
  }
}
