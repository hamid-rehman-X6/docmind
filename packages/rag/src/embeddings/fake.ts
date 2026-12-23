import { createHash } from 'node:crypto';
import { countTokens } from '../chunking/tokenizer.ts';
import { embeddingDimensions, type EmbeddingProvider } from './provider.ts';

export class FakeEmbeddingProvider implements EmbeddingProvider {
  readonly model = 'fake-cl100k-v1';
  readonly dimensions = embeddingDimensions;

  async embed(texts: string[], signal?: AbortSignal) {
    signal?.throwIfAborted();
    const vectors = texts.map((text) => {
      const seed = createHash('sha256').update(text).digest();
      let state = seed.readUInt32LE() || 1;
      const vector = Array.from({ length: this.dimensions }, () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return (state >>> 0) / 2 ** 31 - 1;
      });
      const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
      return vector.map((value) => value / norm);
    });
    return { vectors, totalTokens: texts.reduce((sum, text) => sum + countTokens(text), 0) };
  }
}
