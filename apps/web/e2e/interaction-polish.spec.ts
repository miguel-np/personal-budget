import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request, page }) => {
  const reset = await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.clock.setFixedTime(new Date((await reset.json()).fixtureTime));
  await page.setViewportSize({ width: 320, height: 700 });
});

test('quick periods include today and mark the visible days across a month boundary', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2024, 2, 1, 12));
  await page.goto('/movements');
  await page.locator('.summary-period-disclosure > summary').click();
  await page.getByRole('button', { name: 'Personalizado' }).click();
  await page.getByRole('button', { name: 'Últimos 7 días' }).click();
  const dates = page.locator('.period-fields input');
  await expect(dates.first()).toHaveValue('2024-02-24');
  await expect(dates.last()).toHaveValue('2024-03-01');
  await dates.first().click();
  await expect(page.locator('.calendar-options [data-range="inside"]')).toHaveCount(5);
});

test('search a category without accents and undo clearing it', async ({ page }) => {
  await page.goto('/movements');
  await page.locator('.movement-filter-details > summary').click();
  await page.getByRole('button', { name: 'Buscar categoría' }).click();
  const search = page.getByRole('dialog').getByRole('searchbox');
  await search.fill('alimentacion');
  await search.press('Enter');
  const category = page.getByRole('combobox', { name: 'Categoría', exact: true });
  await expect(category).toHaveValue('synthetic-food');
  await page.getByRole('button', { name: 'Quitar filtros de esta lista' }).click();
  await expect(category).toHaveValue('all');
  await page.getByRole('button', { name: 'Deshacer', exact: true }).click();
  await expect(category).toHaveValue('synthetic-food');
});

test('mobile rows fit their region and expense editing preserves a negative draft', async ({ page }) => {
  await page.goto('/movements');
  const table = page.locator('.transactions-table');
  await table.scrollIntoViewIfNeeded();
  expect(await table.evaluate(el => el.scrollWidth <= el.parentElement!.clientWidth)).toBe(true);
  await page.locator('[data-transaction-edit="synthetic-tx-1"]').click();
  const editor = page.locator('.transaction-edit-dialog');
  const amount = editor.locator('.money-field input');
  await expect(amount).not.toHaveAttribute('aria-invalid', 'true');
  await amount.fill('-10234,5');
  await amount.press('Tab');
  await expect(editor.locator('[data-amount]')).toHaveAttribute('data-amount', '-10.234,50');
  await amount.focus();
  await expect(amount).toHaveValue('-10234,5');
  await expect(page.locator('.mobile-dock')).toBeHidden();
});

test('the mobile shortcut opens the complete menu and returns focus', async ({ page }) => {
  await page.goto('/movements');
  await page.locator('.transactions-table').waitFor();
  await page.evaluate(() => window.scrollTo(0, 500));
  await page.locator('.mobile-dock button').click();
  const menu = page.locator('.summary-menu-toggle');
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(menu).toBeFocused();
  await expect(page.locator('.mobile-dock')).toBeHidden();
});
