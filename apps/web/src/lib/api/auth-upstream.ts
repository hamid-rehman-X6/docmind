export const refreshCookie = 'docmind_refresh';

export function apiOrigin() {
  return process.env.API_ORIGIN ?? 'http://127.0.0.1:3001';
}

export function webCookiePath(cookie: string) {
  return cookie.replace(/Path=\/auth\b/i, 'Path=/');
}
