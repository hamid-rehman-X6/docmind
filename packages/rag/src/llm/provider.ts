export type LlmMessage = { role: 'system' | 'user' | 'assistant'; content: string };
export type LlmRequest = {
  messages: LlmMessage[];
  maxOutputTokens: number;
  purpose: 'rewrite' | 'answer' | 'rerank' | 'judge';
  temperature?: number;
  question: string;
  context?: { text: string }[];
};
export type TokenUsage = { tokensIn: number; tokensOut: number };
export type LlmEvent = { type: 'delta'; text: string } | ({ type: 'usage' } & TokenUsage);
export interface LlmProvider {
  readonly model: string;
  stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent>;
  complete(request: LlmRequest, signal: AbortSignal): Promise<{ text: string } & TokenUsage>;
}

export class LlmError extends Error {
  readonly category: 'network' | 'http' | 'protocol' | 'fake';
  readonly status?: number;
  constructor(category: LlmError['category'], status?: number) {
    super('Language model request failed.');
    this.category = category;
    this.status = status;
  }

  get retryable() {
    return this.category === 'network' || this.status === 429 || (this.status ?? 0) >= 500;
  }
}
