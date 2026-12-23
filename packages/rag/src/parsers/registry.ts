import { PermanentIngestionError } from '../ingestion/errors.ts';
import { parseDocx } from './docx.ts';
import { normalizeText } from './normalize.ts';
import { parsePdf } from './pdf.ts';
import { parseText } from './text.ts';
import type { Page, ParseInput, ParseLimits } from './types.ts';

const pdfMime = 'application/pdf';
const registry = new Map<
  string,
  (data: Uint8Array, limits: ParseLimits) => Page[] | Promise<Page[]>
>([
  [pdfMime, parsePdf],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', parseDocx],
  ['text/plain', parseText],
  ['text/markdown', parseText],
]);

export async function parseInThread({ buffer, mimeType, limits }: ParseInput) {
  const parser = registry.get(mimeType);
  if (!parser) throw new PermanentIngestionError('unsupported');
  const raw = await parser(buffer, limits);
  if (raw.length > limits.maxPages) throw new PermanentIngestionError('pages');
  let characters = 0;
  const pages = raw.map(({ pageNumber, text }) => {
    characters += text.length;
    if (characters > limits.maxCharacters) throw new PermanentIngestionError('characters');
    return { pageNumber, text: normalizeText(text) };
  });
  const textLength = pages.reduce((size, page) => size + page.text.replace(/\s/gu, '').length, 0);
  if (mimeType === pdfMime && textLength < 5) throw new PermanentIngestionError('scanned');
  if (!textLength) throw new PermanentIngestionError('empty');
  return { pages };
}
