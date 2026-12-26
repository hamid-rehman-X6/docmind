import { NextRequest, NextResponse } from 'next/server';
import { afterSignIn, authIssueHeader, type AuthIssue } from './src/features/auth/navigation';
import { apiOrigin, refreshCookie, webCookiePath } from './src/lib/api/auth-upstream';

async function authPage(req: NextRequest, token: string | undefined) {
  const headers = new Headers(req.headers);
  headers.delete(authIssueHeader);
  const render = (issue?: AuthIssue) => {
    if (issue) headers.set(authIssueHeader, issue);
    const response = NextResponse.next({ request: { headers } });
    response.headers.set('cache-control', 'private, no-store');
    return response;
  };

  const prefetch =
    req.headers.has('next-router-prefetch') ||
    ['purpose', 'sec-purpose'].some((name) => req.headers.get(name)?.includes('prefetch'));
  if (!token || prefetch) return render();

  try {
    const session = await fetch(apiOrigin() + '/auth/session', {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
      headers: {
        cookie: refreshCookie + '=' + encodeURIComponent(token),
        origin: req.nextUrl.origin,
      },
    });
    if (session.status === 204) {
      const response = NextResponse.redirect(
        new URL(afterSignIn(req.nextUrl.searchParams.get('next')), req.url),
      );
      response.headers.set('cache-control', 'private, no-store');
      return response;
    }
    await session.body?.cancel().catch(() => {});
    if (session.status === 401) {
      const response = render();
      for (const cookie of session.headers.getSetCookie())
        response.headers.append('set-cookie', webCookiePath(cookie));
      return response;
    }
    return render(session.status === 403 ? 'origin' : 'unavailable');
  } catch {
    return render('unavailable');
  }
}

export function proxy(req: NextRequest) {
  const cookie = req.cookies.get(refreshCookie);
  const path = req.nextUrl.pathname;
  if (path === '/login' || path === '/register') return authPage(req, cookie?.value);
  if (!cookie?.value) {
    const url = new URL('/login', req.url);
    url.searchParams.set('next', path + req.nextUrl.search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ['/workspaces', '/account', '/w/:path*', '/login', '/register'] };
