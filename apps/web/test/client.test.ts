import { afterEach, expect, it, vi } from 'vitest';
import { api, setToken } from '@/lib/api';
import { z } from 'zod';
afterEach(() => {
  vi.unstubAllGlobals();
  setToken('');
});
it('shares a refresh then retries both unauthorized calls', async () => {
  setToken('old');
  let refreshes = 0,
    retries = 0;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/refresh')) {
      refreshes++;
      await new Promise((r) => setTimeout(r, 5));
      return Response.json({ accessToken: 'new' });
    }
    if (new Headers(init.headers).get('Authorization') === 'Bearer new') {
      retries++;
      return Response.json({ ok: true });
    }
    return Response.json({}, { status: 401 });
  });
  const read = () => api('/test', z.object({ ok: z.boolean() }));
  expect(await Promise.all([read(), read()])).toEqual([{ ok: true }, { ok: true }]);
  expect(refreshes).toBe(1);
  expect(retries).toBe(2);
});
