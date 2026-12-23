import type { AnswerConfig } from './config.ts';
import type { RetrievalTrace } from './answer.ts';
import type { SourceChunk } from './retrieval.ts';
import type { Reranker, RerankUsage } from '../rerank/index.ts';

export async function rerankContext(
  query: string,
  fused: SourceChunk[],
  reranker: Reranker | undefined,
  config: AnswerConfig,
  debug: RetrievalTrace,
  signal: AbortSignal,
  log: (code: string) => void,
  account: (usage: RerankUsage) => Promise<void>,
) {
  if (!reranker || reranker.name === 'none' || !fused.length) return fused;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(config.rerankTimeoutMs)]);
  const start = Date.now();
  const candidates = fused.slice(0, config.rerankCandidates);
  const byId = new Map(candidates.map((chunk) => [chunk.id, chunk]));
  const topN = Math.min(candidates.length, config.contextChunks);
  let abort: (() => void) | undefined;
  try {
    deadline.throwIfAborted();
    const expired = new Promise<never>((_resolve, reject) => {
      abort = () => reject(deadline.reason);
      deadline.addEventListener('abort', abort, { once: true });
    });
    const scores = await Promise.race([
      expired,
      reranker.rerank(
        query,
        candidates.map((chunk) => ({
          chunkId: chunk.id,
          text: chunk.content,
          metadata: {
            filename: chunk.filename,
            page: chunk.pageNumber,
            heading: chunk.sectionHeading,
          },
        })),
        topN,
        deadline,
        account,
      ),
    ]);
    const selected = new Set(scores.map((row) => row.chunkId));
    if (
      scores.length !== topN ||
      selected.size !== topN ||
      scores.some(
        ({ chunkId, score }, index) =>
          !byId.has(chunkId) ||
          !Number.isFinite(score) ||
          score < 0 ||
          score > 10 ||
          (index > 0 && score > scores[index - 1]!.score),
      )
    ) {
      throw new Error('Invalid reranker result.');
    }
    const byScore = new Map(
      scores.map((row, index) => [
        row.chunkId,
        { rerankScore: row.score, rerankPosition: index + 1 },
      ]),
    );
    for (const candidate of debug.candidates)
      Object.assign(candidate, byScore.get(candidate.chunkId));
    return scores
      .map(({ chunkId }) => byId.get(chunkId)!)
      .concat(fused.filter((chunk) => !selected.has(chunk.id)));
  } catch {
    signal.throwIfAborted();
    debug.rerank_failed = true;
    log('rerank_failed');
    return fused;
  } finally {
    debug.timings.rerank = Date.now() - start;
    if (abort) deadline.removeEventListener('abort', abort);
  }
}
