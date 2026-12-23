import { expect, test } from 'vitest';
import { chunkDocument, chunkSizes, countTokens, PermanentIngestionError } from '../src/index.ts';

test('keeps overlap, page and heading attribution, and contiguous deterministic indexes', () => {
  const pages = [
    {
      pageNumber: 1,
      text:
        '# Guide\n\n' +
        Array.from(
          { length: 140 },
          (_, index) => `Paragraph ${index} describes the sample 🙂 document.`,
        ).join('\n\n'),
    },
    { pageNumber: 2, text: 'NEXT SECTION\n\nPage two.' },
  ];
  const chunks = chunkDocument(pages, 50);
  expect(chunks.length).toBeGreaterThan(2);
  expect(chunks.map((chunk) => chunk.chunkIndex)).toEqual(chunks.map((_, index) => index));
  expect(chunks[0]).toMatchObject({ pageNumber: 1, sectionHeading: 'Guide' });
  expect(chunks.at(-1)).toMatchObject({ pageNumber: 2, sectionHeading: 'NEXT SECTION' });
  expect(chunks[1]?.content).toContain(chunks[0]?.content.slice(-40) ?? 'unreachable');
  expect(chunkDocument(pages, 50)).toEqual(chunks);
});

test('bounds an unbroken long paragraph and keeps Unicode characters intact', () => {
  const chunks = chunkDocument([{ pageNumber: 7, text: '🧪汉é'.repeat(1800) }], 100);
  expect(chunks.length).toBeGreaterThan(2);
  for (const chunk of chunks) {
    expect(chunk.pageNumber).toBe(7);
    expect(chunk.content).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(chunk.content.trim()).toBeTruthy();
    expect(chunk.tokenCount).toBe(countTokens(chunk.content));
    expect(chunk.tokenCount).toBeLessThanOrEqual(chunkSizes.maximum);
  }
});

test('keeps short input, excludes blank input and enforces the cap', () => {
  expect(
    chunkDocument(
      [
        { pageNumber: 1, text: '  ' },
        { pageNumber: 2, text: 'OK' },
      ],
      1,
    ),
  ).toEqual([{ chunkIndex: 0, content: 'OK', pageNumber: 2, sectionHeading: null, tokenCount: 1 }]);
  expect(() => chunkDocument([{ pageNumber: 1, text: 'word '.repeat(1000) }], 1)).toThrow(
    PermanentIngestionError,
  );
});
