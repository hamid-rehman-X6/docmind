import { setTimeout as sleep } from 'node:timers/promises';
import { openRouterApi } from '../openrouter.ts';
import { LlmError, type LlmEvent, type LlmProvider, type LlmRequest } from './provider.ts';

type ResponseData = {
  choices?: { delta?: { content?: string | null }; message?: { content?: string | null } }[];
  usage?: { prompt_tokens: number; completion_tokens: number } | null;
  error?: unknown;
};
function decode(text: string): ResponseData {
  try {
    const data = JSON.parse(text) as ResponseData | null;
    if (data && typeof data === 'object' && !data.error && Array.isArray(data.choices)) return data;
  } catch {
    // Avoid including provider payloads in errors.
  }
  throw new LlmError('protocol');
}
function usage(data: ResponseData): LlmEvent & { type: 'usage' } {
  const { prompt_tokens: tokensIn, completion_tokens: tokensOut } = data.usage ?? {};
  if (
    typeof tokensIn !== 'number' ||
    typeof tokensOut !== 'number' ||
    !Number.isSafeInteger(tokensIn) ||
    !Number.isSafeInteger(tokensOut) ||
    tokensIn < 0 ||
    tokensOut < 0
  )
    throw new LlmError('protocol');
  return { type: 'usage', tokensIn, tokensOut };
}

async function* frames(response: Response) {
  if (!response.body) throw new LlmError('protocol');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (true) {
      const part = await reader.read().catch(() => {
        throw new LlmError('network');
      });
      if (part.done) return;
      buffer += part.value;
      if (buffer.length > 1_048_576) throw new LlmError('protocol');
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trimEnd();
        buffer = buffer.slice(newline + 1);
        if (line.startsWith('data:')) yield line.slice(5).trimStart();
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class OpenAILlmProvider implements LlmProvider {
  readonly model: string;
  readonly #key: string;
  readonly #service: 'openai' | 'openrouter';
  readonly #http: typeof fetch;
  readonly #wait: (ms: number, signal: AbortSignal) => Promise<unknown>;
  constructor(
    model: string,
    key: string,
    http = fetch,
    wait: (ms: number, signal: AbortSignal) => Promise<unknown> = (ms, signal) =>
      sleep(ms, undefined, { signal }),
    service: 'openai' | 'openrouter' = 'openai',
  ) {
    this.model = model;
    this.#service = service;
    this.#key = key;
    this.#http = http;
    this.#wait = wait;
  }

  private async send(request: LlmRequest, stream: boolean, signal: AbortSignal) {
    const routed = this.#service === 'openrouter';
    const baseUrl = routed ? openRouterApi : 'https://api.openai.com/v1';
    const response = await this.#http(baseUrl + '/chat/completions', {
      redirect: 'error',
      method: 'POST',
      headers: { Authorization: 'Bearer ' + this.#key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        messages: request.messages,
        temperature: request.temperature ?? 0.2,
        ...(routed
          ? { max_tokens: request.maxOutputTokens, reasoning: { enabled: false, exclude: true } }
          : { max_completion_tokens: request.maxOutputTokens, store: false }),
        stream,
        ...(stream ? { stream_options: { include_usage: true } } : {}),
      }),
      signal,
    }).catch(() => {
      signal.throwIfAborted();
      throw new LlmError('network');
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new LlmError('http', response.status);
    }
    return response;
  }
  private async backoff(error: unknown, attempt: number, signal: AbortSignal) {
    signal.throwIfAborted();
    if (attempt >= 2 || !(error instanceof LlmError) || !error.retryable) throw error;
    await this.#wait(250 * 2 ** attempt + Math.round(Math.random() * 200), signal);
  }

  async *stream(request: LlmRequest, signal: AbortSignal): AsyncGenerator<LlmEvent> {
    for (let attempt = 0; ; attempt++) {
      let emitted = false;
      try {
        const response = await this.send(request, true, signal);
        let total: ReturnType<typeof usage> | undefined;
        for await (const frame of frames(response)) {
          if (frame === '[DONE]') {
            if (!total || !emitted) throw new LlmError('protocol');
            yield total;
            return;
          }
          const data = decode(frame);
          const text = data.choices?.[0]?.delta?.content;
          if (typeof text === 'string' && text) {
            emitted = true;
            yield { type: 'delta', text };
          }
          if (data.usage) total = usage(data);
        }
        throw new LlmError('network');
      } catch (error) {
        signal.throwIfAborted();
        if (emitted) throw error;
        await this.backoff(error, attempt, signal);
      }
    }
  }

  async complete(request: LlmRequest, signal: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.send(request, false, signal);
        const body = await response.text().catch(() => {
          throw new LlmError('network');
        });
        const data = decode(body);
        const text = data.choices?.[0]?.message?.content;
        if (typeof text !== 'string' || !text.trim()) throw new LlmError('protocol');
        const { tokensIn, tokensOut } = usage(data);
        return { text, tokensIn, tokensOut };
      } catch (error) {
        await this.backoff(error, attempt, signal);
      }
    }
  }
}
