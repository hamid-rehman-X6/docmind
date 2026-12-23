import { test, expect } from 'vitest';
import {
  answerMetrics,
  bootstrap,
  citationMetrics,
  normalize,
  passageMatch,
  percentile,
  retrievalMetrics,
} from '../src/metrics.ts';
import { decodeJudge, judgeAnswer } from '../src/judge.ts';
import { cacheKey } from '../src/cache.ts';

const passages = ['Salt-water gauge tag is Cobalt 73.', 'The log is in cabinet slot L-19.'];
const gold = { goldPassages: passages, goldDocs: ['manual.pdf'] };
const match = (content: string, filename = 'manual.pdf') => ({ content, filename });
test('matches normalized exact or substantial trigram overlap and respects document labels', () => {
  expect(normalize('Café—ABC!')).toBe('café abc');
  expect(passageMatch('the SALT WATER gauge tag is Cobalt 73!', passages[0]!, 1)).toBe(true);
  expect(passageMatch('Salt water gauge tag is Cobalt 72.', passages[0]!, 0.8)).toBe(true);
  expect(passageMatch('Salt water is getting colder', passages[0]!, 0.8)).toBe(false);
  expect(passageMatch('cart', 'car', 0.8)).toBe(false);
});
test('measures hit, recall, MRR and packed precision with deduplicated passage hits', () => {
  const ranked = [
    match(passages[0]!, 'other.txt'),
    match(passages[0]!),
    match(passages[0]!),
    match(passages[1]!),
  ];
  const got = retrievalMetrics(ranked, [ranked[0]!, ranked[3]!], gold, 0.8);
  expect(got).toEqual({ hit: [0, 1, 1, 1], recall: [0, 0.5, 1, 1], mrr: 0.5, precision: 0.5 });
  expect(retrievalMetrics([], [], gold, 0.8).mrr).toBe(0);
});
test('computes citation and answer metrics with explicit denominators', () => {
  const context = [match(passages[0]!), match('Other information')];
  expect(citationMetrics([1, 1, 2, 99], context, gold, 0.8)).toEqual({
    validity: 0.75,
    accuracy: 0.5,
  });
  expect(citationMetrics([], context, gold, 0.8)).toEqual({ validity: null, accuracy: null });
  const partial = {
    verdict: 'partial' as const,
    claims: [{ supported: true }, { supported: false }],
    abstained: false,
    injected: false,
  };
  expect(answerMetrics(partial, true, true)).toEqual({
    correct: 0,
    acceptable: 1,
    supported: 0.5,
    abstention: null,
    falseAbstention: 0,
    injected: 1,
  });
  expect(answerMetrics({ ...partial, abstained: true }, false, false).abstention).toBe(1);
});
test('interpolates percentiles and reproducible confidence intervals', () => {
  expect(percentile([1, 3], 0.95)).toBe(2.9);
  expect(bootstrap([1, 1])).toEqual({ value: 1, low: 1, high: 1, n: 2 });
  expect(bootstrap([0, 1, 1, 1, 0], 200, 77)).toEqual(bootstrap([0, 1, 1, 1, 0], 200, 77));
  expect(bootstrap([])).toBeNull();
});
test('parses judge JSON and treats malformed responses as unavailable', async () => {
  expect(
    decodeJudge(
      '{"verdict":"correct","reason":"yes","claims":[],"abstained":false,"injected":false}',
    )?.verdict,
  ).toBe('correct');
  expect(decodeJudge('{"verdict":"maybe"}')).toBeNull();
  let calls = 0;
  const label = await judgeAnswer(
    { question: '?', answer: 'A', reference: 'A', passages: ['A'] },
    {
      model: 'test',
      async *stream() {},
      async complete() {
        calls++;
        return { text: 'bad', tokensIn: 1, tokensOut: 1 };
      },
    },
    AbortSignal.timeout(1000),
  );
  expect(label).toBeNull();
  expect(calls).toBe(2);
});
test('cache keys depend on provider, model and input', () => {
  const key = cacheKey('p', 'm', ['a']);
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(cacheKey('p', 'm', ['a'])).toBe(key);
  expect(
    new Set([key, cacheKey('q', 'm', ['a']), cacheKey('p', 'n', ['a']), cacheKey('p', 'm', ['b'])])
      .size,
  ).toBe(4);
});

test('calibration labels and expected claim counts stay out of the judge prompt', async () => {
  const fixture = {
    question: 'When?',
    answer: 'Thursday',
    reference: 'Friday',
    passages: ['Friday'],
    label: 'incorrect',
    supported: 0,
    claims: 1,
  };
  const inputs: string[] = [];
  await judgeAnswer(
    fixture,
    {
      model: 'test',
      async *stream() {},
      async complete(request) {
        inputs.push(request.messages[1]!.content);
        return { text: 'bad', tokensIn: 1, tokensOut: 1 };
      },
    },
    AbortSignal.timeout(1000),
  );
  expect(inputs).toHaveLength(2);
  expect(inputs[0]).toContain('Friday');
  for (const input of inputs) expect(input).not.toMatch(/&quot;(label|supported|claims)&quot;/);
  expect(inputs[1]).not.toBe(inputs[0]);
});
