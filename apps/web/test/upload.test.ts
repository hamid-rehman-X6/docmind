import { vi, it, expect, afterEach } from 'vitest';
import { transfer, type Attempt } from '@/features/documents/transfer';
import { request } from '@/lib/api';
vi.mock('@/lib/api', () => ({ request: vi.fn() }));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it('resumes completion after storage succeeds without uploading the bytes twice', async () => {
  const id = crypto.randomUUID();
  const ticket = {
    documentId: id,
    uploadUrl: 'https://example.test/file',
    expiresAt: '2030-01-01',
    headers: {},
  };
  const attempt: Attempt = { ticket };
  let puts = 0;
  class Xhr {
    upload = {};
    status = 200;
    onload = () => {};
    onloadend = () => {};
    open() {}
    setRequestHeader() {}
    send() {
      puts++;
      this.onload();
      this.onloadend();
    }
  }
  vi.stubGlobal('XMLHttpRequest', Xhr);
  vi.mocked(request)
    .mockRejectedValueOnce(new Error('Queue unavailable'))
    .mockResolvedValueOnce(
      Response.json({
        id,
        filename: 'x.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1,
        status: 'queued',
        pageCount: null,
        uploadedByName: 'Test User',
        errorMessage: null,
        attempts: 0,
        createdAt: 'now',
        updatedAt: 'now',
      }),
    );
  const states: string[] = [];
  const run = () =>
    transfer(id, new File(['a'], 'x.pdf'), attempt, new AbortController().signal, (s) =>
      states.push(s),
    );
  await expect(run()).rejects.toThrow('Queue unavailable');
  expect(attempt.sent).toBe(true);
  await expect(run()).resolves.toHaveProperty('status', 'queued');
  expect(puts).toBe(1);
  expect(states).toEqual(['uploading', 'processing', 'processing']);
});
