import { setTimeout as sleep } from 'node:timers/promises';
import { countTokens } from '../chunking/tokenizer.ts';
import { LlmError, type LlmProvider, type LlmRequest, type LlmEvent } from './provider.ts';

export function estimateInput(request: LlmRequest) {
  return 3 + request.messages.reduce((sum, message) => sum + 4 + countTokens(message.content), 0);
}
export class FakeLlmProvider implements LlmProvider {
  readonly model = 'fake-chat-v1';
  readonly #delayMs: number;
  calls = 0;

  constructor(delayMs = 4) {
    this.#delayMs = delayMs;
  }

  async *stream(request: LlmRequest, signal: AbortSignal): AsyncGenerator<LlmEvent> {
    this.calls++;
    const excerpt =
      request.context?.[0]?.text
        .replace(/[[\]<>]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 480) ?? '';
    const pieces = excerpt.split(/(?<=\s)/u);
    let text = '';
    for (const piece of [...pieces, ' [1]']) {
      signal.throwIfAborted();
      await sleep(
        request.question.includes('[simulate slow]') ? Math.max(220, this.#delayMs) : this.#delayMs,
        undefined,
        { signal },
      );
      if (text && request.question.includes('[simulate error]')) throw new LlmError('fake');
      if (countTokens(text + piece) > request.maxOutputTokens) break;
      text += piece;
      yield { type: 'delta', text: piece };
    }
    yield { type: 'usage', tokensIn: estimateInput(request), tokensOut: countTokens(text) };
  }

  async complete(request: LlmRequest, signal: AbortSignal) {
    this.calls++;
    signal.throwIfAborted();
    const text = request.question
      .replace(/\s+\[simulate (slow|error)\]/g, '')
      .slice(0, request.maxOutputTokens * 3);
    return { text, tokensIn: estimateInput(request), tokensOut: countTokens(text) };
  }
}
