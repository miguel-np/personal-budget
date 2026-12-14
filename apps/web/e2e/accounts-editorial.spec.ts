import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('account filters keep closed balances visible without changing the saved analysis scope', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const response = await request.get(fixture + '/api/v1/accounts');
  expect(response.ok()).toBe(true);
  const payload = await response.json();
  payload.data.push({ id: 'closed-fixture', name: 'Archivo sintético', closed: true, offBudget: true, currentBalanceMinor: null, classification: null, currencyCode: 'EUR' });
  await page.route('**/api/v1/accounts', (route) => route.fulfill({ json: payload }));
  await page.goto('/accounts');
  const filter = page.getByRole('combobox', { name: 'Mostrar', exact: true });
  await filter.selectOption('closed');
  const closed = page.getByRole('article', { name: 'Archivo sintético' });
  await expect(closed.getByText('Saldo desconocido')).toBeVisible();
  await expect(closed.getByRole('button', { name: /Ver movimientos/ })).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Cuenta sintética', exact: true })).not.toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Buscar cuentas' });
  await search.fill('sin coincidencia');
  await page.getByRole('button', { name: 'Limpiar filtros' }).press('Enter');
  await expect(search).toBeFocused();
  await expect(filter).toHaveValue('all');
  expect((await (await request.get(fixture + '/__test__/state')).json()).accountScope).toEqual({ mode: 'all', accountIds: [] });
});

test('native amounts disclose unavailable conversion and keyboard reaches the scoped analysis controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/accounts');
  const nativeAccount = page.getByRole('article', { name: 'Cuenta sintética secundaria' });
  await expect(nativeAccount.getByText(/654,32.*(?:GBP|£)/)).toBeVisible();
  await expect(nativeAccount.getByText(/No existe tipo de cambio/)).toBeVisible();
  await nativeAccount.getByText('Procedencia y patrimonio', { exact: false }).press('Enter');
  await expect(nativeAccount.getByText('Contribución al patrimonio')).toBeVisible();

  await page.getByRole('link', { name: 'Cambiar cuentas del análisis' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeFocused();
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
});
