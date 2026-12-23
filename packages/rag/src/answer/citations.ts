import type { SourceChunk } from './retrieval.ts';

export type AnswerCitation = {
  index: number;
  chunkId: string;
  documentId: string;
  filename: string;
  page: number | null;
  snippet: string;
};

function outsideInlineCode(line: string, replace: (text: string) => string) {
  const delimiters = [...line.matchAll(/`+/g)];
  let output = '';
  let start = 0;
  for (let i = 0; i < delimiters.length; i++) {
    const open = delimiters[i]!;
    let closeIndex = i + 1;
    while (closeIndex < delimiters.length && delimiters[closeIndex]![0].length !== open[0].length)
      closeIndex++;
    const close = delimiters[closeIndex];
    if (!close) continue;
    const end = close.index + close[0].length;
    output += replace(line.slice(start, open.index)) + line.slice(open.index, end);
    start = end;
    i = closeIndex;
  }
  return output + replace(line.slice(start));
}

export function extractCitations(
  text: string,
  sources: SourceChunk[],
  onMarker?: (index: number) => void,
) {
  const citations = new Map<number, AnswerCitation>();
  let fence: { char: string; length: number } | undefined;
  const clean = text
    .split('\n')
    .map((line) => {
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (fence) {
        if (
          marker &&
          marker[1]![0] === fence.char &&
          marker[1]!.length >= fence.length &&
          !marker[2]?.trim()
        )
          fence = undefined;
        return line;
      }
      if (marker) {
        fence = { char: marker[1]![0]!, length: marker[1]!.length };
        return line;
      }
      // Keep code spans, escaped brackets, and indented code as literal text.
      if (/^( {4}|\t)/.test(line)) return line;
      return outsideInlineCode(line, (outside) =>
        outside.replace(/\\\[\d+\]|\[(\d+)\](?!\()/g, (whole, markerIndex: string | undefined) => {
          if (markerIndex === undefined) return whole;
          const index = Number(markerIndex);
          onMarker?.(index);
          const source = sources[index - 1];
          if (!source) return '';
          if (!citations.has(index))
            citations.set(index, {
              index,
              chunkId: source.id,
              documentId: source.documentId,
              filename: source.filename,
              page: source.pageNumber,
              snippet: source.content.trim().slice(0, 480),
            });
          return '[' + index + ']';
        }),
      );
    })
    .join('\n');
  return { text: clean, citations: [...citations.values()].sort((a, b) => a.index - b.index) };
}
