import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const evalRoot = fileURLToPath(new URL('../', import.meta.url));
export const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
export const questionSchema = z
  .object({
    id: z.string().min(1),
    split: z.enum(['dev', 'test']),
    category: z.string().min(1),
    question: z.string().min(1),
    goldAnswer: z.string().nullable(),
    goldPassages: z.array(z.string().min(1)),
    goldDocs: z.array(z.string().min(1)),
    answerable: z.boolean(),
    notes: z.string(),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() }))
      .optional(),
    injectionMarker: z.string().optional(),
  })
  .refine((row) =>
    row.answerable
      ? row.goldAnswer !== null && row.goldPassages.length > 0 && row.goldDocs.length > 0
      : row.goldAnswer === null && !row.goldPassages.length && !row.goldDocs.length,
  );
export type Question = z.infer<typeof questionSchema>;
export async function readJsonl<T>(file: URL, schema: z.ZodType<T>) {
  const source = await readFile(file, 'utf8');
  const rows = source
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => schema.parse(JSON.parse(line)));
  return { source, rows };
}
