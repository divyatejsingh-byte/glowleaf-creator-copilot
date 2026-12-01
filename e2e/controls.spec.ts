import { expect, test, type Page } from '@playwright/test';

async function demo(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Run demo' }).click();
  await expect(page.getByText('SIMULATED (demo)')).toBeVisible();
}

test('Scan now shows a last scanned time and the auto toggle works', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Not scanned yet')).toBeVisible();
  await page.getByRole('button', { name: 'Scan now' }).click();
  await expect(page.getByText(/Last scanned/)).toBeVisible();
  const auto = page.getByRole('switch');
  await auto.check();
  await expect(auto).toBeChecked();
});

test('analytics bar and outcome mix appear after the demo', async ({ page }) => {
  await demo(page);
  const bar = page.getByRole('region', { name: 'Analytics' });
  await expect(bar.getByText('Budget committed')).toBeVisible();
  await expect(bar.getByText('Saved below max fee')).toBeVisible();
  await expect(bar.getByText('Non-Excel emails ignored')).toBeVisible();
  await expect(bar.getByText('Outcome mix')).toBeVisible();
  await expect(bar.getByText('No model calls yet')).toBeVisible();
});

test('campaign switcher moves between All campaigns and one campaign', async ({ page }) => {
  await demo(page);
  await page.getByTitle('Switch campaign').click();
  await page.getByRole('menuitem', { name: /All campaigns/ }).click();
  await expect(page.getByRole('heading', { name: 'All campaigns' })).toBeVisible();
  await page.getByRole('row', { name: /^Open / }).first().click();
  await expect(page.getByText('SIMULATED (demo)')).toBeVisible();
});

test('filter chips, search and summary lines work on the creator table', async ({ page }) => {
  await demo(page);
  const group = page.getByRole('group', { name: 'Filter by status' });
  await group.getByRole('button', { name: /^Confirmed/ }).click();
  await expect(group.getByRole('button', { name: /^Confirmed/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/deal locked|locked in/).first()).toBeVisible();
  await group.getByRole('button', { name: /^All/ }).click();
  await page.getByRole('searchbox', { name: 'Search creators' }).fill('zzzz-nobody');
  await expect(page.getByText('No creators match this filter.')).toBeVisible();
});

test('arrow keys open the inspector and move between creators', async ({ page }) => {
  await demo(page);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ArrowDown');
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  const first = await dlg.textContent();
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => await dlg.textContent()).not.toBe(first);
});
