import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

test('the first question stays open when its chat gets a saved URL', async ({ page }) => {
  const email = 'chat-' + Date.now() + '@example.test';
  const password = 'Docmind-chat-test-1';
  const data = { email, password, name: 'Alex', workspaceName: 'Chat review' };
  const registration = await page.request.post('/api/auth/register', { data });
  expect(registration.ok()).toBe(true);
  const { workspace } = await registration.json();
  const login = await page.request.post('/api/auth/login', { data: { email, password } });
  expect(login.ok()).toBe(true);

  const home = '/w/' + workspace.id;
  await page.goto(home + '/documents');
  await page.getByLabel('Upload files').setInputFiles({
    name: 'office-guide.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      'Office hours: The front desk opens at 9:00 a.m. and closes at 5:00 p.m. on weekdays.',
    ),
  });
  await expect(page.getByRole('cell', { name: 'indexed', exact: true })).toBeVisible({
    timeout: 60000,
  });
  await page.getByRole('link', { name: 'Chat', exact: true }).click();
  const question = page.getByRole('textbox', { name: 'Question' });
  await question.evaluate((element) => element.setAttribute('data-chat-regression', 'original'));
  const streamReady = Promise.withResolvers<void>();
  await page.route('**/conversations/*/messages', async (route) => {
    await streamReady.promise;
    await route.continue();
  });
  const text = 'Office hours';
  try {
    await question.fill(text);
    await question.press('Enter');
    await expect(page.locator('.msg.user')).toContainText(text);
    await expect(page).toHaveURL(/\/chat\/[^/]+$/);
    await expect(question).toHaveAttribute('data-chat-regression', 'original');
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: text })).toHaveAttribute('aria-current', 'page');
  } finally {
    streamReady.resolve();
  }
  await expect(page.locator('.msg.assistant')).toContainText(/front desk/i);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('.msg.assistant')).toContainText('Generation stopped');
  await page.getByRole('button', { name: 'Regenerate' }).click();
  const citation = page.getByRole('button', { name: 'Open source 1', exact: true });
  await expect(citation).toBeVisible();
  await expect(page.getByRole('button', { name: 'Regenerate' })).toBeVisible();
  await citation.click();
  const source = page.getByRole('dialog', { name: 'Document source' });
  await expect(source.getByText('office-guide.txt', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(citation).toBeFocused();
  await expect(question).toHaveAttribute('data-chat-regression', 'original');
  await expect(page.locator('.msg.user')).toHaveCount(1);
  await expect(page.locator('.msg.assistant')).toHaveCount(1);
  await page.getByRole('link', { name: 'New chat', exact: true }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.locator('.msg.user')).toHaveCount(0);
  await page.getByRole('link', { name: text }).click();
  await expect(page.locator('.msg.user')).toContainText(text);

  const options = page.getByRole('button', { name: 'Chat options' });
  await options.press('Enter');
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const rename = page.getByRole('dialog', { name: 'Rename conversation' });
  const newTitle = 'Front desk hours';
  await rename.getByRole('textbox', { name: 'Chat name' }).fill(newTitle);
  await rename.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('heading', { name: newTitle })).toBeVisible();

  for (const [theme, width] of [
    ['light', 1280],
    ['dark', 375],
  ] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveClass(new RegExp(theme));
    await page.setViewportSize({ width, height: 850 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(
      axe.violations
        .filter(({ impact }) => impact === 'serious' || impact === 'critical')
        .map(({ id, nodes }) => [id, nodes.map(({ target }) => target)]),
    ).toEqual([]);
    if (process.env.E2E_SCREENSHOTS_DIR) {
      const dir = resolve(process.env.E2E_SCREENSHOTS_DIR);
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: resolve(dir, 'chat-' + theme + '-' + width + '.png') });
    }
  }

  const history = page.getByRole('button', { name: 'Open chat history' });
  await history.click();
  const drawer = page.getByRole('dialog', { name: 'Chat history' });
  await drawer.getByRole('searchbox', { name: 'Search conversations' }).fill('nobody');
  await expect(drawer.getByText('No chats match your search.')).toBeVisible();
  await drawer.getByRole('searchbox', { name: 'Search conversations' }).clear();
  await expect(drawer.getByRole('link', { name: newTitle })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.keyboard.press('Escape');
  await expect(history).toBeFocused();
  await expect(question).toBeVisible();
});
