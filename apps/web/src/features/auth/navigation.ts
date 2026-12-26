export const authIssueHeader = 'x-docmind-auth-issue';

export const authNotice = {
  origin: 'Sign-in is unavailable at this address. Check the configured web origin.',
  unavailable: 'The sign-in service is temporarily unavailable. Try again shortly.',
};

export type AuthIssue = keyof typeof authNotice;

export function afterSignIn(next: string | null) {
  const origin = 'https://docmind.invalid';
  if (next?.startsWith('/')) {
    try {
      const target = new URL(next, origin);
      const protectedPage =
        target.pathname === '/workspaces' ||
        target.pathname === '/account' ||
        target.pathname.startsWith('/w/');
      if (target.origin === origin && protectedPage)
        return target.pathname + target.search + target.hash;
    } catch {
      // Fall back to the workspace list for malformed destinations.
    }
  }
  return '/workspaces';
}
