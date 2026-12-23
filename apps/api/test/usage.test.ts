import { test, expect } from 'vitest';
import { csvCell, monthPace, zeroFill } from '../src/modules/chat/usage.ts';
test('fills every intersected UTC day including a partial final day', () => {
  expect(
    zeroFill(new Date('2026-02-01T18:00:00Z'), new Date('2026-02-04T12:00:00Z'), {
      '2026-02-03': 123,
    }),
  ).toEqual([
    { date: '2026-02-01', tokens: 0 },
    { date: '2026-02-02', tokens: 0 },
    { date: '2026-02-03', tokens: 123 },
    { date: '2026-02-04', tokens: 0 },
  ]);
});
test('reports monthly pace and quota thresholds using UTC and one elapsed day minimum', () => {
  const date = new Date('2026-01-11T00:00:00Z');
  expect(monthPace(date, 80, 100)).toEqual({
    projectedMonthTokens: 248,
    quotaStatus: 'warning',
    quota: { used: 80, quota: 100, resetsAt: '2026-02-01T00:00:00.000Z' },
  });
  expect(monthPace(date, 79, 100).quotaStatus).toBe('normal');
  expect(monthPace(date, 100, 100).quotaStatus).toBe('exceeded');
});
test('neutralizes CSV formulas and quotes commas, quotes and newlines', () => {
  for (const value of ['=1+1', '+1', '-1', '@A', '  =2', '\t=x'])
    expect(csvCell(value)).toBe('"\'' + value + '"');
  expect(csvCell('a,b"\nc')).toBe('"a,b""\nc"');
});
