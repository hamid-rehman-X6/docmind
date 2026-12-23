import { PermanentIngestionError } from '../ingestion/errors.ts';

export const embeddingDimensions = 1536;
export type EmbeddingResult = { vectors: number[][]; totalTokens: number };
export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[], signal?: AbortSignal): Promise<EmbeddingResult>;
}

export function validateEmbeddings(result: EmbeddingResult, size: number, dimensions: number) {
  if (
    result.vectors.length !== size ||
    result.vectors.some(
      (vector) =>
        vector.length !== dimensions ||
        !vector.every(Number.isFinite) ||
        !vector.some((value) => Math.fround(value) !== 0) ||
        vector.some((value) => !Number.isFinite(Math.fround(value))),
    )
  )
    throw new PermanentIngestionError('dimensions');
  if (!Number.isSafeInteger(result.totalTokens) || result.totalTokens < 0)
    throw new PermanentIngestionError('embeddingResponse');
}
