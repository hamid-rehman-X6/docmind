import { PermanentIngestionError } from '../ingestion/errors.ts';
import type { Page } from '../parsers/types.ts';
import { countTokens } from './tokenizer.ts';

export const chunkSizes = { target: 600, overlap: 100, maximum: 800 } as const;
const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
type Span = { start: number; end: number };

export type TextChunk = {
  chunkIndex: number;
  content: string;
  pageNumber: number;
  sectionHeading: string | null;
  tokenCount: number;
};

function* boundedSpans(text: string, span: Span, budget: number): Generator<Span> {
  for (let start = span.start; start < span.end;) {
    // Bound work even if a whole page is one long line or contains no punctuation.
    let end = Math.min(span.end, start + budget * 4);
    while (end > start + 1 && countTokens(text.slice(start, end)) > budget) {
      end = start + Math.floor((end - start) * 0.8);
    }
    if (end < span.end && /[\uD800-\uDBFF]/u.test(text.charAt(end - 1))) end--;
    if (end <= start) end = start + ((text.codePointAt(start) ?? 0) > 0xffff ? 2 : 1);
    yield { start, end };
    start = end;
  }
}

function* splitPage(text: string): Generator<Span> {
  const budget = chunkSizes.target - chunkSizes.overlap;
  for (const paragraph of text.matchAll(/\S[\s\S]*?(?=\n\n|$)/g)) {
    const start = paragraph.index;
    const value = paragraph[0];
    if (value.length <= budget * 4 && countTokens(value) <= budget) {
      yield { start, end: start + value.length };
      continue;
    }
    for (const sentence of segmenter.segment(value)) {
      yield* boundedSpans(
        text,
        { start: start + sentence.index, end: start + sentence.index + sentence.segment.length },
        budget,
      );
    }
  }
}

function headingAt(line: string) {
  const markdown = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/u)?.[1];
  if (markdown) return markdown;
  const trimmed = line.trim();
  if (
    trimmed.length >= 4 &&
    trimmed.length <= 100 &&
    /\p{Lu}/u.test(trimmed) &&
    trimmed === trimmed.toUpperCase() &&
    !/[.!?]$/u.test(trimmed)
  )
    return trimmed;
  return undefined;
}

function overlapStart(text: string, start: number, end: number) {
  let first = Math.max(start, end - chunkSizes.overlap * 8);
  let last = end;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    const boundary = /[\uDC00-\uDFFF]/u.test(text.charAt(middle)) ? middle + 1 : middle;
    if (countTokens(text.slice(boundary, end)) <= chunkSizes.overlap) last = middle;
    else first = middle + 1;
  }
  return /[\uDC00-\uDFFF]/u.test(text.charAt(first)) ? first + 1 : first;
}

export function* splitDocument(pages: Page[], maxChunks: number): Generator<TextChunk> {
  let chunkIndex = 0;
  let sectionHeading: string | null = null;
  for (const { pageNumber, text } of pages) {
    const headings = [...text.matchAll(/^.*\S.*$/gm)].flatMap((line) => {
      const heading = headingAt(line[0]);
      return heading ? [{ offset: line.index, heading }] : [];
    });
    let start: number | undefined;
    let end = 0;
    let nextHeading = 0;

    function advanceHeading(offset: number) {
      for (
        let entry = headings[nextHeading];
        entry && entry.offset <= offset;
        entry = headings[++nextHeading]
      ) {
        sectionHeading = entry.heading;
      }
    }

    function makeChunk(from: number, to: number) {
      const raw = text.slice(from, to);
      const content = raw.trim();
      if (!content) return;
      advanceHeading(from + raw.length - raw.trimStart().length);
      if (chunkIndex >= maxChunks) throw new PermanentIngestionError('chunks');
      const tokenCount = countTokens(content);
      if (tokenCount > chunkSizes.maximum) throw new PermanentIngestionError('embeddingLimit');
      return { chunkIndex: chunkIndex++, content, pageNumber, sectionHeading, tokenCount };
    }

    for (const span of splitPage(text)) {
      start ??= span.start;
      if (end > start && countTokens(text.slice(start, span.end)) > chunkSizes.target) {
        const chunk = makeChunk(start, end);
        if (chunk) yield chunk;
        start = overlapStart(text, start, end);
        if (countTokens(text.slice(start, span.end)) > chunkSizes.maximum) start = span.start;
      }
      end = span.end;
    }
    if (start !== undefined) {
      const chunk = makeChunk(start, end);
      if (chunk) yield chunk;
    }
    advanceHeading(text.length);
  }
}

export function chunkDocument(pages: Page[], maxChunks: number): TextChunk[] {
  return [...splitDocument(pages, maxChunks)];
}
