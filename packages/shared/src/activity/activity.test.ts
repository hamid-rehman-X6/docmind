import { expect, test, vi } from 'vitest';
import { activityCatalog, buildActivityEvent } from './event.ts';
import { createActivityBuffer } from './buffer.ts';
import { classifyActivityError } from './errors.ts';

const ctx = {
  workspaceId: '51f219af-e800-4811-9c78-97b58e968605',
  actorLabel: 'Ali',
  targetType: 'document' as const,
  targetLabel: 'Handbook.pdf',
};

test('catalog has a strict details schema, a builder, and a visibility policy for every action', () => {
  expect(Object.keys(activityCatalog).length).toBeGreaterThan(45);
  for (const [key, event] of Object.entries(activityCatalog)) {
    expect(key).toMatch(/^[a-z]+\.[a-z0-9_.-]+$/);
    expect(event.schema.safeParse({ prompt: 'secret' }).success).toBe(false);
    expect(event.summary).toBeTypeOf('function');
    expect(['admin', 'own', 'workspace']).toContain(event.visibility);
    if (event.outcome === 'failure') {
      expect(event.explanation('INTERNAL_ERROR')).toBeTruthy();
      expect(event.hint('INTERNAL_ERROR')).toBeTruthy();
    }
  }
});

test('stores plain summaries and strips forbidden metadata', () => {
  const entry = buildActivityEvent('document.upload.completed', {
    ...ctx,
    details: { bytes: 2048 },
  });
  expect(entry?.summary).toMatchInlineSnapshot('"Ali uploaded Handbook.pdf (2.0 KB)."');
  expect(() =>
    buildActivityEvent('document.upload.completed', {
      ...ctx,
      details: { bytes: 1, prompt: 'Private question' } as { bytes: number },
    }),
  ).toThrow();
  const sensitive = buildActivityEvent(
    'document.upload.completed',
    {
      ...ctx,
      targetLabel: 'https://s3.example.com/file?X-Amz-Signature=private',
      actorLabel: 'token=SECRET',
      requestId: 'sk-abcdef0123456789',
      ipAddress: '127.0.0.1',
      userAgent: 'private',
      details: { bytes: 1, prompt: 'Private question' } as { bytes: number },
    },
    { production: true },
  );
  expect(sensitive?.details).toEqual({ bytes: 1 });
  expect(sensitive?.summary).toBe('A workspace member uploaded a document (1 B).');
  expect(sensitive?.requestId).toBeUndefined();
  expect(sensitive?.ipAddress).toBeUndefined();
  expect(sensitive?.userAgent).toBeUndefined();
  const long = buildActivityEvent('workspace.created', {
    ...ctx,
    actorLabel: 'A'.repeat(200),
    targetLabel: '<b>Test</b>\n*'.repeat(80),
    details: {},
  });
  expect(long?.summary.length).toBeLessThanOrEqual(240);
  expect(long?.summary).not.toMatch(/[<>*\n]/);
  expect(buildActivityEvent('ingestion.discarded', { ...ctx, details: {} })).toBeUndefined();
});

test('classifies parser, provider, and API failures without raw error text', () => {
  for (const [code, expected] of [
    ['scanned', 'NO_EXTRACTABLE_TEXT'],
    ['corrupt', 'CORRUPT_FILE'],
    ['dimensions', 'EMBEDDING_DIMENSION_MISMATCH'],
    ['LLM_TIMEOUT', 'LLM_TIMEOUT'],
    ['QUEUE_UNAVAILABLE', 'QUEUE_UNAVAILABLE'],
    ['arbitrary provider payload', 'INTERNAL_ERROR'],
  ])
    expect(classifyActivityError(code)).toBe(expected);
  expect(classifyActivityError('embeddingHttp', 429)).toBe('EMBEDDING_RATE_LIMITED');
});

test('a bounded buffer batches, isolates a failed insert, and flushes at shutdown', async () => {
  const insert = vi.fn(async (id: string, rows: { workspaceId: string }[]) => {
    if (id === 'broken') throw new Error('Database unavailable');
    return rows.length;
  });
  const warn = vi.fn();
  const buffer = createActivityBuffer(insert, warn, { capacity: 3, batchSize: 3 });
  for (const id of ['broken', 'ok', 'ok', 'overflow']) buffer.emit({ workspaceId: id });
  expect(buffer.metrics().buffered).toBe(3);
  await buffer.shutdown();
  expect(insert.mock.calls.map(([, rows]) => rows.length)).toEqual([1, 2]);
  expect(warn).toHaveBeenCalledWith(1);
  expect(buffer.metrics()).toEqual({ written: 2, dropped: 2, buffered: 0, insertFailures: 1 });
});
