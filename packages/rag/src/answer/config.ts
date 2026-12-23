export const retrievalDefaults = {
  vectorK: 20,
  keywordK: 20,
  contextChunks: 6,
  rrfK: 60,
  minSimilarity: 0.35,
  contextTokens: 4400,
  historyMessages: 12,
  historyTokens: 1600,
  rewrite: true,
  maxOutputTokens: 800,
};

export type AnswerConfig = typeof retrievalDefaults & {
  prices: { embed: number; input: number; output: number };
};
