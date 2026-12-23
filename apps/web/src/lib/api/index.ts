import { z } from 'zod';
import { loginResponse, apiFailure } from '@docmind/shared/ui-requests';
let access = '',
  flight: Promise<string> | undefined;
export function setToken(value: string) {
  access = value;
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly documentId?: string,
  ) {
    super(message);
  }
}
export async function errorOf(r: Response) {
  const result = apiFailure.safeParse(await r.json().catch(() => null));
  const e = result.success ? result.data.error : undefined;
  return new ApiError(
    r.status,
    e?.code ?? 'REQUEST_FAILED',
    e?.message ?? 'The request could not be completed.',
    e?.documentId,
  );
}
function refresh() {
  return (flight ??= (async () => {
    const r = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
    if (!r.ok) throw await errorOf(r);
    return (access = loginResponse.parse(await r.json()).accessToken);
  })().finally(() => {
    flight = undefined;
  }));
}
export async function request(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
  secure = true,
) {
  if (
    typeof window !== 'undefined' &&
    (process.env.NEXT_PUBLIC_MOCK_PENDING_ENDPOINTS === 'true' ||
      (process.env.NODE_ENV === 'development' &&
        process.env.NEXT_PUBLIC_MOCK_PENDING_ENDPOINTS !== 'false')) &&
    /\/(conversations|usage|admin\/queue|chunks)(\/|\?|$)/.test(path)
  ) {
    await (await import('../mocks/browser')).start();
  }
  async function send(token: string) {
    return fetch('/api' + path, {
      method,
      signal,
      credentials: 'same-origin',
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  try {
    const token = secure ? access || (await refresh()) : '';
    let r = await send(token);
    if (secure && r.status === 401) {
      r = await send(access && access !== token ? access : await refresh());
    }
    if (!r.ok) throw await errorOf(r);
    return r;
  } catch (e) {
    if (secure && e instanceof ApiError && e.status === 401) {
      access = '';
      window.location.replace(
        '/login?next=' + encodeURIComponent(location.pathname + location.search),
      );
    }
    throw e;
  }
}
export async function api<T>(
  path: string,
  schema: z.ZodType<T>,
  method = 'GET',
  body?: unknown,
  secure = true,
) {
  const r = await request(path, method, body, undefined, secure);
  return schema.parse(r.status === 204 ? undefined : await r.json());
}
