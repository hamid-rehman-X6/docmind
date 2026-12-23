export type SourceChunk = {
  id: string;
  documentId: string;
  filename: string;
  content: string;
  pageNumber: number | null;
  sectionHeading: string | null;
  tokenCount: number;
};
export type VectorHit = SourceChunk & { similarity: number };
export type KeywordHit = SourceChunk & { rank: number };
type Fused = { chunk: SourceChunk; score: number; similarity?: number; rank?: number };

export function reciprocalRankFusion(vectors: VectorHit[], keywords: KeywordHit[], k: number) {
  const fused = new Map<string, Fused>();
  for (const list of [vectors, keywords]) {
    const seen = new Set<string>();
    for (const chunk of list) {
      if (seen.has(chunk.id)) continue;
      seen.add(chunk.id);
      const item = fused.get(chunk.id) ?? { chunk, score: 0 };
      item.score += 1 / (k + seen.size);
      if ('similarity' in chunk) item.similarity = chunk.similarity;
      if ('rank' in chunk) item.rank = chunk.rank;
      fused.set(chunk.id, item);
    }
  }
  return [...fused.values()].sort(
    (a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id),
  );
}

export function isRelevant(vectors: VectorHit[], keywords: KeywordHit[], threshold: number) {
  return keywords.length > 0 || vectors.some(({ similarity }) => similarity >= threshold);
}
