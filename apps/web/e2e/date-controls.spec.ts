import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request, page }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.clock.setFixedTime(new Date(2026, 2, 15, 12));
});

test('month and day pickers support adjacent periods, leap day and dismissal', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/movements');
  await page.locator('.summary-period-disclosure > summary').click();
  const field = page.getByLabel('Selecciona un mes', { exact: true });
  await field.fill('2025-01');
  await page.getByRole('button', { name: 'Mes anterior', exact: true }).click();
  await expect(field).toHaveValue('2024-12');
  await field.click();
  const picker = page.getByRole('dialog');
  await picker.getByRole('button', { name: /febrero de 2024/i }).click();
  await expect(field).toHaveValue('2024-02');
  await expect(field).toBeFocused();
  await expect(page.locator('.period-fields .date-display')).toBeVisible();
  await page.getByRole('button', { name: 'Día', exact: true }).click();
  const day = page.getByLabel('Selecciona un día', { exact: true });
  await day.fill('2024-02-28');
  await day.press('Alt+ArrowDown');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(day).toHaveValue('2024-02-29');
  await day.click();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(day).toBeFocused();
  await expect(day).toHaveValue('2024-02-29');
  await page.getByRole('button', { name: 'Día siguiente', exact: true }).click();
  await expect(day).toHaveValue('2024-03-01');
});

test('month selection respects the maximum and allows returning to this month', async ({ page }) => {
  await page.goto('/assistant');
  const field = page.getByLabel('Mes a comparar', { exact: true });
  await field.click();
  const picker = page.getByRole('dialog');
  await expect(picker.getByRole('button', { name: /abril de 2026/i })).toBeDisabled();
  await expect(picker.getByRole('button', { name: 'Siguiente' })).toBeDisabled();
  await picker.getByRole('button', { name: 'Este mes' }).click();
  await expect(field).toHaveValue('2026-03');
});

test('removing a collapsed filter preserves the query, clearing search returns focus', async ({ page }) => {
  await page.goto('/movements?categoryId=synthetic-food');
  const search = page.getByRole('searchbox', { name: 'Buscar' });
  await search.fill('Supermercado');
  await page.getByRole('button', { name: /Quitar filtro Alimentación/ }).click();
  await expect(search).toHaveValue('Supermercado');
  await expect(page.locator('.movement-filter-details > summary')).toBeFocused();
  await page.getByRole('button', { name: 'Borrar búsqueda' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
});

test('jumping years does not commit a date before choosing the day', async ({ page }) => {
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Día', exact: true }).click();
  const field = page.getByLabel('Selecciona un día', { exact: true });
  await field.fill('2026-03-15');
  await field.click();
  const picker = page.getByRole('dialog');
  await picker.locator('header div button').click();
  await picker.getByRole('button', { name: '2026', exact: true }).click();
  await picker.getByRole('button', { name: '2024', exact: true }).click();
  await picker.getByRole('button', { name: /febrero de 2024/i }).click();
  await expect(field).toHaveValue('2026-03-15');
  await picker.getByRole('button', { name: /29 feb 2024/i }).click();
  await expect(field).toHaveValue('2024-02-29');
});

test('Escape dismisses only the calendar inside an open movement editor', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/movements');
  await page.locator('[data-transaction-edit="synthetic-tx-1"]').click();
  const editor = page.getByRole('dialog', { name: 'Revisar cambios' });
  const date = editor.getByLabel('Fecha', { exact: true });
  const original = await date.inputValue();
  await date.press('Alt+ArrowDown');
  await expect(page.getByRole('dialog', { name: 'Elegir fecha' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(date).toBeFocused();
  await expect(date).toHaveValue(original);
  await expect(editor).toBeVisible();
});
