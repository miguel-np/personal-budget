import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 760 });
  await page.clock.setFixedTime(new Date(2026, 2, 15, 12));
  await page.route('**/api/v1/budgets', route => route.fulfill({ json: { data: [
    { key: 'a'.repeat(64), active: true, name: 'Presupuesto existente' },
  ], movementContext: 'c'.repeat(64) } }));
});

for (const control of ['date', 'category'] as const) {
  test('manual draft survives a calendar or category selection: ' + control, async ({ page }) => {
    const writes: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/') && request.method() !== 'GET') writes.push(path);
    });
    await page.goto('/movements');
    await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
    const form = page.locator('form.tool-panel').filter({ has: page.getByRole('combobox', { name: 'Cuenta destino', exact: true }) });
    const date = form.getByLabel('Fecha', { exact: true });
    const category = form.getByRole('combobox', { name: 'Categoría', exact: true });
    await expect(date).toHaveValue('2026-03-15');
    await expect(category).toHaveValue('');

    if (control === 'date') {
      await date.press('Alt+ArrowDown');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('Enter');
      await expect(date).toHaveValue('2026-03-14');
    } else {
      await form.getByRole('button', { name: 'Buscar categoría' }).click();
      const picker = page.getByRole('dialog', { name: 'Buscar categoría' });
      await picker.getByRole('searchbox').fill('alimentacion');
      await picker.getByRole('searchbox').press('Enter');
      await expect(category).toHaveValue('synthetic-food');
    }

    await page.getByRole('link', { name: 'Personal Budget, ir al resumen' }).press('Enter');
    await expect(page).toHaveURL('/');
    await page.goBack();
    await expect(form).toBeVisible();
    await expect(date).toHaveValue(control === 'date' ? '2026-03-14' : '2026-03-15');
    await expect(category).toHaveValue(control === 'category' ? 'synthetic-food' : '');
    await expect(form.getByRole('textbox', { name: 'Concepto', exact: true })).toHaveValue('');
    await expect(form.getByRole('button', { name: 'Confirmar y registrar' })).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test('cancelling calendar and category search does not create an untouched draft', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && request.method() !== 'GET') writes.push(path);
  });
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
  const form = page.locator('form.tool-panel').filter({ has: page.getByRole('combobox', { name: 'Cuenta destino', exact: true }) });
  const date = form.getByLabel('Fecha', { exact: true });
  await date.press('Alt+ArrowDown');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Escape');
  await expect(date).toHaveValue('2026-03-15');
  await form.getByRole('button', { name: 'Buscar categoría' }).click();
  const search = page.getByRole('dialog', { name: 'Buscar categoría' }).getByRole('searchbox');
  await search.fill('alimentacion');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await search.press('Escape');
  await expect(form.getByRole('combobox', { name: 'Categoría', exact: true })).toHaveValue('');
  await expect(page.getByRole('dialog', { name: 'Buscar categoría' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Personal Budget, ir al resumen' }).click();
  await expect(page).toHaveURL('/');
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Añadir un movimiento' })).toBeVisible();
  await expect(form).toHaveCount(0);
  expect(writes).toEqual([]);
});
