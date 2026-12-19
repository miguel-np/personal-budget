import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

test.use({ timezoneId: 'UTC' });

test('Movimientos conserva los importes sin atribuirles la divisa de análisis', async ({ request, page }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  expect(reset.ok()).toBe(true);
  const { fixtureTime } = await reset.json() as { fixtureTime: string };
  await page.clock.setFixedTime(new Date(fixtureTime));
  await page.setViewportSize({ width: 320, height: 640 });
  const date = new Date(fixtureTime).toISOString().slice(0, 10);
  const shared = { account: 'synthetic-account-1', date, amount: -2400, displayCurrency: 'GBP', displayAmountMinor: null };
  const writes: string[] = [];
  page.on('request', (entry) => {
    if (new URL(entry.url()).pathname.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method());
  });
  await page.route(/\/api\/v1\/(?:preferences\/currency|reports\/summary)(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const payload = await response.json();
    if (new URL(route.request().url()).pathname.endsWith('/currency')) payload.data.displayCurrency = 'GBP';
    else payload.data.currency = 'GBP';
    await route.fulfill({ response, json: payload });
  });
  await page.route(/\/api\/v1\/transactions\?/, (route) => route.fulfill({ json: {
    data: [
      { ...shared, id: 'unknown', payee_name: 'Origen desconocido', currencyCode: null },
      { ...shared, id: 'unknown-zero', payee_name: 'Cero sin divisa', currencyCode: null, amount: 0 },
      { ...shared, id: 'known', payee_name: 'Euros sin convertir', currencyCode: 'EUR' },
      { ...shared, id: 'converted', payee_name: 'Euros convertidos', currencyCode: 'EUR', displayAmountMinor: -2000 },
    ],
    pagination: { total: 4, limit: 20, offset: 0 },
  } }));
  await page.goto('/movements');
  const row = (name: string) => page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
  const unknown = row('Origen desconocido');
  await expect(unknown).toContainText('-2400 unidades menores (divisa de origen desconocida)');
  await expect(unknown).not.toContainText(/GBP|£|EUR|€|24,00/);
  await expect(row('Cero sin divisa')).toContainText('0 unidades menores (divisa de origen desconocida)');
  await expect(row('Euros sin convertir')).toContainText(/24,00\s*€/u);
  await expect(row('Euros sin convertir')).toContainText('Sin conversión de análisis');
  await expect(row('Euros convertidos')).toContainText(/20,00\s*GBP|£\s*20,00/u);
  await expect(row('Euros convertidos')).not.toContainText('Sin conversión de análisis');

  await unknown.getByRole('button', { name: 'Editar', exact: true }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Revisar cambios' });
  const amount = dialog.getByRole('textbox', { name: 'Importe del registro' });
  await expect(amount).toHaveAccessibleDescription(/Divisa de origen desconocida.*unidades menores/);
  await amount.fill('-25,00');
  await dialog.getByRole('button', { name: 'Previsualizar cambios' }).press('Enter');
  const preview = dialog.getByRole('region', { name: 'Previsualización de cambios' });
  await expect(preview).toContainText('-2400 unidades menores (divisa de origen desconocida)');
  await expect(preview).toContainText('-2500 unidades menores (divisa de origen desconocida)');
  await expect(preview).not.toContainText(/GBP|£|EUR|€|24,00|25,00/);
  await dialog.getByRole('button', { name: 'Cancelar' }).press('Enter');
  await expect(unknown.getByRole('button', { name: 'Editar', exact: true })).toBeFocused();
  expect(writes).toEqual([]);
});
