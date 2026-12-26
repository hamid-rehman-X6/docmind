import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
const folder = resolve(process.env.E2E_SCREENSHOTS_DIR ?? '../../docs/screenshots');
async function audit(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(
    result.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .map((v) => [v.id, v.nodes.map((n) => n.target)]),
  ).toEqual([]);
}
async function capture(page: Page, key: string) {
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: resolve(folder, key + '.png'), animations: 'disabled' });
}
test('public pages fit supported widths and themes', async ({ page }) => {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const path of ['/', '/login']) {
      await page.goto(path);
      for (const width of [375, 768, 1280, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (width === 375 || width === 1280) {
          await audit(page);
          await capture(page, (path === '/' ? 'landing' : 'login') + '-' + theme + '-' + width);
        }
      }
    }
  }
});
test('register, upload, index, cite and manage role access', async ({ page, browser }) => {
  test.setTimeout(200000);
  const email = 'reader-' + Date.now() + '@example.test',
    password = 'Test-docmind-3971';
  await page.goto('/register');
  await page.getByLabel('Your name').fill('Morgan Lane');
  await page.getByLabel('Workspace name').fill('Reading room');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'New workspace' }).click();
  await page.getByRole('dialog').getByLabel('Workspace name').fill('Research team');
  await page.getByRole('dialog').getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Workspace overview' })).toBeVisible();
  const home = page.url();
  await page.getByRole('link', { name: 'Documents', exact: true }).click();
  await page
    .getByLabel('Upload files')
    .setInputFiles('../../packages/rag/test/fixtures/two-pages.pdf');
  await expect(page.getByRole('cell', { name: 'indexed', exact: true })).toBeVisible({
    timeout: 60000,
  });
  await expect(page.getByRole('cell', { name: 'Morgan Lane', exact: true })).toBeVisible();
  await capture(page, 'documents-light-desktop');
  await audit(page);
  await page.getByRole('link', { name: 'Chat', exact: true }).click();
  const question = page.getByLabel('Question', { exact: true });
  await page.getByRole('button', { name: 'Summarize the key points' }).click();
  await expect(question).toBeFocused();
  await expect(question).toHaveValue('Summarize the key points in my documents.');
  await question.fill('DocMind');
  await question.evaluate((element) => element.setAttribute('data-chat-regression', 'original'));
  await page.getByRole('button', { name: 'Send question' }).click();
  await expect(page.locator('.msg.user')).toContainText('DocMind');
  await page.waitForURL('**/chat/*', { timeout: 20000, waitUntil: 'domcontentloaded' });
  await expect(question).toHaveAttribute('data-chat-regression', 'original');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(page.locator('.msg.assistant')).toContainText(/page|First|Second/);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('.msg.assistant')).toContainText('Generation stopped');
  await expect(question).toHaveAttribute('data-chat-regression', 'original');
  await page.getByRole('button', { name: 'Regenerate', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open source 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Retrieval details' }).click();
  const inspector = page.getByRole('dialog', { name: 'Retrieval details' });
  await expect(inspector.getByRole('heading', { name: 'Pipeline stages' })).toBeVisible();
  await expect(inspector.getByText('two-pages.pdf', { exact: true }).first()).toBeVisible();
  await inspector.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(inspector).toBeHidden();
  await expect(page.locator('.msg.assistant')).toHaveCount(1);
  await expect(page.locator('.msg.assistant')).toContainText(/page text for DocMind/);
  await page.getByRole('button', { name: 'Open source 1' }).click();
  await expect(page.getByRole('dialog').getByRole('link', { name: 'Open document' })).toBeVisible();
  await capture(page, 'chat-citation-light-desktop');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await audit(page);
  await page.goto('/account');
  await page.getByRole('combobox', { name: 'Appearance' }).click();
  await page.getByRole('option', { name: 'Dark', exact: true }).click();
  await page.goto(home + '/documents');
  await expect(page.getByRole('cell', { name: 'indexed', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  const navigation = page.getByRole('button', { name: 'Open navigation' });
  await navigation.click();
  const drawer = page.getByRole('dialog', { name: 'Navigation' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('combobox', { name: 'Switch workspace' }).click();
  await expect(page.getByRole('option', { name: 'Research team' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(navigation).toBeFocused();
  await capture(page, 'documents-dark-mobile');
  await audit(page);
  for (const theme of ['dark', 'light'] as const) {
    await page.goto('/account');
    const appearance = page.getByRole('combobox', { name: 'Appearance' });
    await appearance.focus();
    await appearance.press('Enter');
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.getByRole('option', { name: theme, exact: false }).click();
    await expect(page.locator('html')).toHaveClass(new RegExp(theme));
    await appearance.press('Enter');
    await page
      .getByRole('listbox')
      .evaluate((menu) => Promise.all(menu.getAnimations().map((animation) => animation.finished)));
    await audit(page);
    await capture(page, 'appearance-menu-' + theme + '-mobile');
    await page.keyboard.press('Escape');
    const routes = [
      ['', 'Workspace overview'],
      ['/usage', 'Usage'],
      ['/settings', 'Workspace settings'],
      ['/admin/queue', 'Ingestion queue'],
      ['/members', 'Members'],
      ['/chat', 'Workspace chat'],
    ] as const;
    for (const [suffix, heading] of routes) {
      await page.goto(home + suffix);
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      await audit(page);
      if (!suffix) await capture(page, 'dashboard-' + theme + '-mobile');
    }
  }
  const member = await browser.newContext({ baseURL: new URL(home).origin });
  try {
    const memberEmail = 'member-' + Date.now() + '@example.test';
    expect(
      (
        await member.request.post('/api/auth/register', {
          data: { name: 'Member', email: memberEmail, password, workspaceName: 'Private' },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await member.request.post('/api/auth/login', { data: { email: memberEmail, password } })
      ).ok(),
    ).toBe(true);
    await page.goto(home + '/members');
    await page.getByRole('button', { name: 'Add member' }).click();
    await page.getByLabel('Email of existing account').fill(memberEmail);
    await page.getByRole('dialog').getByRole('button', { name: 'Add member' }).click();
    await expect(page.getByText(memberEmail)).toBeVisible();
    const m = await member.newPage();
    await m.goto(home);
    await expect(m.getByRole('heading', { name: 'Workspace overview' })).toBeVisible();
    await expect(m.getByRole('link', { name: 'Queue', exact: true })).toHaveCount(0);
    await m.goto(home + '/admin/queue');
    await expect(m.getByText('Administrator access required')).toBeVisible();
    await m.goto(home + '/chat');
    await m.getByRole('textbox', { name: 'Question', exact: true }).fill('DocMind');
    await m.getByRole('button', { name: 'Send question' }).click();
    await expect(m.getByRole('button', { name: 'Open source 1' })).toBeVisible();
    await expect(m.getByRole('button', { name: 'Retrieval details' })).toHaveCount(0);
  } finally {
    await member.close();
  }
  await page.goto('/account');
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto(home);
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
});

test('quota warning is visible at eighty percent', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email address').fill('quota-fixture@example.test');
  await page.getByLabel('Password', { exact: true }).fill('Local-test-password-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('link', { name: /Quota checks/ }).click();
  await page.getByRole('link', { name: 'Usage', exact: true }).click();
  await expect(page.getByText(/Monthly quota warning/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeVisible();
});
