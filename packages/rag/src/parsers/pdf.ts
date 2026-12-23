import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PermanentIngestionError } from '../ingestion/errors.ts';
import { normalizeText } from './normalize.ts';
import type { Page, ParseLimits } from './types.ts';

export async function parsePdf(data: Uint8Array, limits: ParseLimits) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const task = getDocument({
    data: new Uint8Array(data),
    stopAtErrors: true,
    useSystemFonts: false,
    useWasm: false,
    standardFontDataUrl: pathToFileURL(join(root, 'standard_fonts') + sep).href,
    cMapUrl: pathToFileURL(join(root, 'cmaps') + sep).href,
    cMapPacked: true,
    verbosity: 0,
  });

  try {
    const pdf = await task.promise;
    if (pdf.numPages > limits.maxPages) throw new PermanentIngestionError('pages');
    const pages: Page[] = [];
    let chars = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const stream = page.streamTextContent().getReader();
      let text = '';
      try {
        for (;;) {
          const { done, value } = await stream.read();
          if (done) break;
          for (const item of value.items) {
            if (!('str' in item)) continue;
            const part = item.str + (item.hasEOL ? '\n' : '');
            chars += part.length;
            if (chars > limits.maxCharacters) throw new PermanentIngestionError('characters');
            text += part;
          }
        }
      } finally {
        stream.releaseLock();
        page.cleanup();
      }
      pages.push({ pageNumber, text: normalizeText(text) });
    }
    return pages;
  } catch (error) {
    if (error instanceof PermanentIngestionError) throw error;
    throw new PermanentIngestionError('corrupt');
  } finally {
    await task.destroy();
  }
}
