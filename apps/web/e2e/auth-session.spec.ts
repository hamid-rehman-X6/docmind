import { test, expect } from '@playwright/test';

test('login recovers when the account behind a browser cookie has been deleted', async ({
  page,
}) => {
  const email = `reset-${crypto.randomUUID()}@example.test`;
  const password = 'Test-session-restore-41';
  const registration = await page.request.post('/api/auth/register', {
    data: { email, password, name: 'Avery', workspaceName: 'Before database reset' },
  });
  expect(registration.status()).toBe(201);
  const account = (await registration.json()) as {
    user: { id: string };
    workspace: { id: string };
  };
  const login = await page.request.post('/api/auth/login', { data: { email, password } });
  expect(login.status()).toBe(200);

  const loginLink = page.getByRole('link', { name: 'Log in', exact: true }).first();
  await page.goto('/');
  await loginLink.click();
  await expect(page).toHaveURL(/\/workspaces$/);
  await expect(page.getByRole('link', { name: /Before database reset/ })).toBeVisible();

  await page.goto('/');
  const reset = await page.request.delete('http://127.0.0.1:3101/__e2e/account', {
    data: { userId: account.user.id, workspaceId: account.workspace.id },
  });
  expect(reset.status()).toBe(204);
  const cookies = () =>
    page
      .context()
      .cookies()
      .then((values) => values.map((cookie) => cookie.name));
  expect(await cookies()).toContain('docmind_refresh');

  await loginLink.click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await expect.poll(cookies).not.toContain('docmind_refresh');

  await page.goto('/w/' + account.workspace.id);
  await expect(page).toHaveURL(/\/login\?next=/);
  expect(new URL(page.url()).searchParams.get('next')).toBe('/w/' + account.workspace.id);
});
