import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { parse } from '../src/index.ts';

const limits = { maxPages: 10, maxCharacters: 10_000, timeoutMs: 10_000 };
const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url));

test('extracts actual PDF page numbers', async () => {
  await expect(parse(await fixture('two-pages.pdf'), 'application/pdf', limits)).resolves.toEqual({
    pages: [
      { pageNumber: 1, text: 'First page text for DocMind.' },
      { pageNumber: 2, text: 'Second page text for DocMind.' },
    ],
  });
}, 15_000);

test('extracts raw DOCX text and normalizes UTF-8 without dropping markdown headings', async () => {
  const docx = await parse(
    await fixture('sample.docx'),
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    limits,
  );
  expect(docx.pages).toEqual([
    { pageNumber: 1, text: 'Sample DOCX paragraph.\n\nSecond paragraph.' },
  ]);
  const markdown = await parse(await fixture('sample.md'), 'text/markdown', limits);
  expect(markdown.pages[0]?.text.startsWith('# Setup\n\n')).toBe(true);
  const text = await parse(await fixture('sample.txt'), 'text/plain', limits);
  expect(text.pages[0]?.text).toBe('Café with spaces.\n\nNext paragraph.');
}, 15_000);

test('rejects corrupt and empty PDFs as permanent failures', async () => {
  await expect(
    parse(await fixture('corrupt.pdf'), 'application/pdf', limits),
  ).rejects.toMatchObject({ name: 'PermanentIngestionError', code: 'corrupt' });
  await expect(parse(await fixture('empty.pdf'), 'application/pdf', limits)).rejects.toThrow(
    'No extractable text (scanned document?). OCR is not supported yet.',
  );
}, 15_000);

test('enforces page, extracted text and thread deadline limits', async () => {
  await expect(
    parse(await fixture('two-pages.pdf'), 'application/pdf', { ...limits, maxPages: 1 }),
  ).rejects.toMatchObject({ code: 'pages' });
  await expect(
    parse(await fixture('sample.txt'), 'text/plain', { ...limits, maxCharacters: 2 }),
  ).rejects.toMatchObject({ code: 'characters' });
  await expect(
    parse(
      await fixture('sample.docx'),
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      { ...limits, timeoutMs: 1 },
    ),
  ).rejects.toMatchObject({ code: 'timeout' });
}, 15_000);
