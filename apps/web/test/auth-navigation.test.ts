import { expect, test } from 'vitest';
import { afterSignIn } from '@/features/auth/navigation';

test('keeps a local protected destination after signing in', () => {
  expect(afterSignIn('/w/workspace/documents?upload=1')).toBe('/w/workspace/documents?upload=1');
  expect(afterSignIn('/workspaces?choose=1')).toBe('/workspaces?choose=1');
  expect(afterSignIn('/account')).toBe('/account');
});

test('falls back to workspaces when the destination would escape the app or reopen auth', () => {
  for (const next of [
    null,
    '/login',
    '/register',
    '//foreign.test/account',
    '/\\foreign.test/account',
    'https://foreign.test/workspaces',
    '/w/../login',
  ]) {
    expect(afterSignIn(next)).toBe('/workspaces');
  }
});
