import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

async function screenshotAndAudit(page: Page, theme: string, width: number) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(
    result.violations
      .filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))
      .map((v) => [v.id, v.nodes.map((node) => node.target)]),
  ).toEqual([]);
  const dir = resolve(process.env.E2E_SCREENSHOTS_DIR ?? '../../docs/screenshots');
  await mkdir(dir, { recursive: true });
  await page.screenshot({
    path: resolve(dir, 'activity-' + theme + '-' + width + '.png'),
    animations: 'disabled',
  });
}

test('workspace activity explains a failed upload, filters, and refreshes live', async ({
  page,
}) => {
  test.setTimeout(180000);
  const email = 'activity-' + Date.now() + '@example.test';
  const password = 'Docmind-activity-test-1';
  const registered = await page.request.post('/api/auth/register', {
    data: { name: 'Taylor', email, password, workspaceName: 'Activity review' },
  });
  expect(registered.ok()).toBe(true);
  const { workspace } = await registered.json();
  const login = await page.request.post('/api/auth/login', { data: { email, password } });
  expect(login.ok()).toBe(true);
  const { accessToken } = await login.json();
  const home = '/w/' + workspace.id;
  await page.goto(home + '/documents');
  await page.getByLabel('Upload files').setInputFiles('../../packages/rag/test/fixtures/empty.pdf');
  await expect(page.getByRole('link', { name: 'View document failure' })).toBeVisible({
    timeout: 60000,
  });
  await page.getByRole('link', { name: 'View document failure' }).click();
  const drawer = page.getByRole('dialog', { name: 'Activity details' });
  await expect(drawer.getByText(/no readable text/i)).toBeVisible();
  await expect(drawer.getByText(/run OCR/i)).toBeVisible();
  await expect(drawer.getByRole('heading', { name: 'Related events' })).toBeVisible();
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Problems only' }).click();
  await expect(page).toHaveURL(/minSeverity=warning/);
  await expect(page.getByText(/no readable text/i).first()).toBeVisible();
  await page.getByText('More filters', { exact: true }).click();
  const severity = page.getByRole('combobox', { name: 'Severity' });
  await expect(severity).toHaveText('Warning and above');
  await severity.press('Enter');
  const error = page.getByRole('option', { name: 'Error', exact: true });
  await error.focus();
  await error.press('Enter');
  await expect(page).toHaveURL(/severity=error/);
  await expect(severity).toHaveText('Error');
  await expect(severity).toBeFocused();
  await page.getByRole('combobox', { name: 'Outcome' }).click();
  await page.getByRole('option', { name: 'Failure', exact: true }).click();
  await expect(page).toHaveURL(/outcome=failure/);
  await page.getByRole('combobox', { name: 'Actor' }).click();
  await expect(page.getByRole('option', { name: 'Me', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByText('More filters', { exact: true }).click();
  await page.getByRole('button', { name: 'Everything', exact: true }).click();
  await expect(page.getByText('Activity review', { exact: true }).first()).toBeVisible();
  const create = await page.request.post('/api/workspaces/' + workspace.id + '/conversations', {
    headers: { Authorization: 'Bearer ' + accessToken },
    data: { title: 'This is private' },
  });
  expect(create.ok()).toBe(true);
  await expect(page.getByText(/Taylor created a conversation/i)).toBeVisible();
  await expect(page.getByText('This is private', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'System status', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Service status', exact: true })).toBeVisible();
  await expect(
    page
      .getByRole('heading', { name: 'Worker', exact: true })
      .locator('..')
      .getByText('Online', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Timeline', exact: true }).click();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveClass(new RegExp(theme));
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await screenshotAndAudit(page, theme, width);
    }
  }
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const filters = page.getByRole('dialog', { name: 'Activity filters' });
  await filters.getByRole('combobox', { name: 'Outcome' }).click();
  await expect(page.getByRole('option', { name: 'Failure', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(filters).toBeVisible();
  await filters.getByRole('button', { name: 'Done' }).click();
  const day = page.locator('.activity-day h2').first();
  await day.evaluate((heading) => {
    window.scrollBy(0, heading.getBoundingClientRect().top + 60);
  });
  await expect.poll(async () => Math.round((await day.boundingBox())?.y ?? -1)).toBe(0);
});
