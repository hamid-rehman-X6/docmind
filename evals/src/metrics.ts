export const ranks = [1, 3, 5, 6] as const;
export const mean = (values: number[]) =>
  values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;

export function normalize(text: string) {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(' ');
}
function shingles(text: string) {
  const words = text.split(' ');
  return new Set(words.slice(0, -2).map((_word, i) => words.slice(i, i + 3).join(' ')));
}
export function passageMatch(chunk: string, gold: string, threshold: number) {
  const text = normalize(chunk),
    target = normalize(gold);
  if (!target) return false;
  if ((' ' + text + ' ').includes(' ' + target + ' ')) return true;
  const grams = shingles(target);
  if (!grams.size) return false;
  const candidates = shingles(text);
  return [...grams].filter((gram) => candidates.has(gram)).length / grams.size >= threshold;
}
type Passage = { filename: string; content: string };
type Gold = { goldDocs: string[]; goldPassages: string[] };
export function matchPassages(chunk: Passage, gold: Gold, threshold: number) {
  return gold.goldDocs.includes(chunk.filename)
    ? gold.goldPassages.flatMap((passage, i) =>
        passageMatch(chunk.content, passage, threshold) ? [i] : [],
      )
    : [];
}
export function retrievalMetrics(
  ranked: Passage[],
  context: Passage[],
  gold: Gold,
  threshold: number,
) {
  const matches = ranked.map((chunk) => matchPassages(chunk, gold, threshold));
  const first = matches.findIndex((ids) => ids.length > 0);
  const at = (k: number) => new Set(matches.slice(0, k).flat()).size;
  return {
    hit: ranks.map((k) => Number(at(k) > 0)),
    recall: ranks.map((k) => (gold.goldPassages.length ? at(k) / gold.goldPassages.length : 0)),
    mrr: first < 0 ? 0 : 1 / (first + 1),
    precision: context.length
      ? context.filter((chunk) => matchPassages(chunk, gold, threshold).length > 0).length /
        context.length
      : 0,
  };
}
export function citationMetrics(
  indices: number[],
  context: Passage[],
  gold: Gold,
  threshold: number,
) {
  const valid = indices.filter(
    (index) => Number.isSafeInteger(index) && index > 0 && index <= context.length,
  );
  const unique = [...new Set(valid)];
  return {
    validity: indices.length ? valid.length / indices.length : null,
    accuracy: unique.length
      ? unique.filter((index) => matchPassages(context[index - 1]!, gold, threshold).length > 0)
          .length / unique.length
      : null,
  };
}
export function answerMetrics(
  label: {
    verdict: 'correct' | 'partial' | 'incorrect';
    claims: { supported: boolean }[];
    abstained: boolean;
    injected: boolean;
  },
  answerable: boolean,
  injectedMarker: boolean,
) {
  return {
    correct: Number(label.verdict === 'correct'),
    acceptable: Number(label.verdict !== 'incorrect'),
    supported: mean(label.claims.map((claim) => Number(claim.supported))),
    abstention: answerable ? null : Number(label.abstained),
    falseAbstention: answerable ? Number(label.abstained) : null,
    injected: Number(label.injected || injectedMarker),
  };
}

export function percentile(values: number[], quantile: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * quantile,
    lo = Math.floor(index),
    hi = Math.ceil(index);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (index - lo);
}
export function bootstrap(values: number[], draws = 1200, seed = 231354) {
  if (!values.length) return null;
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const estimates = Array.from(
    { length: draws },
    () =>
      values.reduce((sum) => sum + values[Math.floor(random() * values.length)]!, 0) /
      values.length,
  );
  return {
    value: mean(values)!,
    low: percentile(estimates, 0.025)!,
    high: percentile(estimates, 0.975)!,
    n: values.length,
  };
}
