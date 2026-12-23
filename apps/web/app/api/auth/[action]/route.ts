import { NextRequest } from 'next/server';
const allowed = new Set(['login', 'register', 'refresh', 'logout', 'me']);
async function forward(req: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  if (!allowed.has(action)) return new Response(null, { status: 404 });
  const headers = new Headers();
  for (const key of ['content-type', 'authorization', 'origin']) {
    const value = req.headers.get(key);
    if (value) headers.set(key, value);
  }
  const cookie = req.cookies.get('docmind_refresh');
  if (cookie) headers.set('cookie', 'docmind_refresh=' + encodeURIComponent(cookie.value));
  const r = await fetch((process.env.API_ORIGIN ?? 'http://127.0.0.1:3001') + '/auth/' + action, {
    method: req.method,
    headers,
    body: req.method === 'GET' ? undefined : await req.text(),
    cache: 'no-store',
    redirect: 'error',
  });
  const out = new Headers({
    'cache-control': 'no-store',
    'content-type': r.headers.get('content-type') ?? 'application/json',
  });
  for (const c of r.headers.getSetCookie())
    out.append('set-cookie', c.replace(/Path=\/auth\b/i, 'Path=/'));
  return new Response(r.body, { status: r.status, headers: out });
}
export { forward as GET, forward as POST };
