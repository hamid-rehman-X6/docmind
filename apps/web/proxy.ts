import { NextRequest, NextResponse } from 'next/server';
export function proxy(req: NextRequest) {
  const auth = req.cookies.has('docmind_refresh'),
    p = req.nextUrl.pathname;
  if (auth && (p === '/login' || p === '/register'))
    return NextResponse.redirect(new URL('/workspaces', req.url));
  if (!auth && p !== '/login' && p !== '/register') {
    const url = new URL('/login', req.url);
    url.searchParams.set('next', p + req.nextUrl.search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}
export const config = { matcher: ['/workspaces', '/account', '/w/:path*', '/login', '/register'] };
