import { expect, test } from '@playwright/test';

const active = {
  status: 'active', includeInNetWorth: true, currency: 'EUR', kind: 'investment_portfolio', valuations: [],
};
const asset = { ...active, id: 'asset-1', name: 'Cartera ficticia' };
const second = { ...active, id: 'asset-2', name: 'Depósito ficticio' };
const archived = { ...active, id: 'asset-3', name: 'Activo archivado ficticio', status: 'archived' };
const receiptDoc = {
  id: 'doc-1', fileName: 'recibo.pdf', displayName: 'Recibo ficticio', mediaType: 'application/pdf', sizeBytes: 1200,
  tags: [], classification: 'receipt', reviewStatus: 'pending', addedAt: '2026-12-01', links: [],
};
const oldDocument = { ...receiptDoc, id: 'doc-2', displayName: 'Contrato archivado ficticio', archivedAt: '2026-12-02' };

test.beforeEach(async ({ request, page }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.route('**/api/v1/wealth/summary', (route) => route.fulfill({ json: { data: {
    asOfDate: '2026-12-14', currency: 'EUR', status: 'incomplete', netWorthMinor: null,
    actual: { netWorthMinor: null, assetsMinor: 0, liabilitiesMinor: 0, accountCount: 3 },
    external: { netWorthMinor: null, assetsMinor: 0, liabilitiesMinor: 0, itemCount: 2 },
    liquidity: { cashLikeExternalMinor: 0 }, warnings: ['Una valoración pendiente.'],
  } } }));
  await page.route('**/api/v1/wealth', (route) => route.fulfill({ json: { data: {
    version: 1, settings: { staleAfterDays: 180, includeOffBudgetAccounts: true },
    assets: [asset, second, archived], accountClassifications: [],
  } } }));
  await page.route('**/api/v1/documents?includeArchived=true', (route) => route.fulfill({ json: { data: [receiptDoc, oldDocument] } }));
});

test('wealth archives and valuation forms remain independent at a narrow width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/patrimony');
  await expect(page.locator('.wealth-composition')).toContainText('Activos externos');
  await expect(page.locator('.wealth-composition .signed-amount-bar')).toHaveCount(0);
  await page.getByRole('link', { name: 'Ir al inventario' }).press('Enter');
  await expect(page.getByRole('heading', { name: /Activos y pasivos externos/ })).toBeFocused();
  await page.getByRole('checkbox', { name: 'Mostrar archivados', exact: true }).check();
  await expect(page.getByRole('heading', { name: archived.name })).toBeVisible();
  await expect(page.getByRole('heading', { name: oldDocument.displayName })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Mostrar justificantes archivados' }).check();
  await expect(page.getByRole('heading', { name: oldDocument.displayName })).toBeVisible();

  const first = page.locator('.wealth-asset-card').filter({ has: page.getByRole('heading', { name: asset.name }) });
  const other = page.locator('.wealth-asset-card').filter({ has: page.getByRole('heading', { name: second.name }) });
  await first.getByText('Añadir valoración', { exact: true }).press('Enter');
  await other.getByText('Añadir valoración', { exact: true }).press('Enter');
  await first.getByLabel('Importe (EUR)').fill('123,45');
  await expect(other.getByLabel('Importe (EUR)')).toHaveValue('');
  await expect(first.getByLabel('Importe (EUR)')).toHaveValue('123,45');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a document can be linked despite an inventory error and its export attachment is opt-in', async ({ page }) => {
  await page.route('**/api/v1/wealth', (route) => route.fulfill({ status: 503, json: { error: { message: 'Inventario no disponible.' } } }));
  let linked: unknown;
  await page.route('**/api/v1/documents/doc-1/links', async (route) => {
    linked = route.request().postDataJSON();
    await route.fulfill({ json: { data: receiptDoc } });
  });
  await page.goto('/patrimony');
  await expect(page.getByText('No se ha podido cargar el inventario')).toBeVisible();
  const receipt = page.locator('.local-document-card').filter({ has: page.getByRole('heading', { name: receiptDoc.displayName }) });
  await receipt.getByText('Vincular a un movimiento', { exact: true }).press('Enter');
  await receipt.getByLabel('ID del movimiento').fill('transaccion-ficticia');
  await receipt.getByRole('combobox', { name: 'Cuenta', exact: true }).selectOption('synthetic-account-1');
  await receipt.getByLabel('Fecha', { exact: true }).fill('2026-12-05');
  await receipt.getByRole('button', { name: 'Guardar vínculo' }).click();
  await expect(page.getByText(/Vínculo guardado/)).toBeVisible();
  expect(linked).toEqual([{ transactionId: 'transaccion-ficticia', accountId: 'synthetic-account-1', transactionDate: '2026-12-05' }]);

  const metadata = page.getByRole('checkbox', { name: 'Metadatos y vínculos de justificantes' });
  const files = page.getByRole('checkbox', { name: /Incluir los archivos de los justificantes/ });
  await metadata.check();
  await expect(files).not.toBeChecked();
  await files.check();
  await metadata.uncheck();
  await metadata.check();
  await expect(files).not.toBeChecked();
});

for (const example of [
  { currency: 'EUR', valid: [['12,34', 1234], ['12.34', 1234], ['0', 0], ['90071992547409,91', Number.MAX_SAFE_INTEGER]], invalid: ['1e3', '0x10', '12,345', '-12', '1 2', '90071992547409,92'] },
  { currency: 'JPY', valid: [['12', 12]], invalid: ['12,5'] },
  { currency: 'KWD', valid: [['12,345', 12345]], invalid: ['12.3456'] },
] as const) {
  test('a valuation validates native precision before saving ' + example.currency, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.emulateMedia({ colorScheme: example.currency === 'KWD' ? 'dark' : 'light' });
    const assetInCurrency = { ...asset, currency: example.currency };
    const saved: { valuedAt: string; amountMinor: number; currency: string; source: string }[] = [];
    await page.route('**/api/v1/wealth', (route) => route.fulfill({ json: { data: {
      version: 1, settings: { staleAfterDays: 180, includeOffBudgetAccounts: true },
      assets: [assetInCurrency], accountClassifications: [],
    } } }));
    await page.route('**/api/v1/wealth/assets/' + asset.id + '/valuations', (route) => {
      expect(route.request().method()).toBe('POST');
      saved.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { data: saved.at(-1) } });
    });

    await page.goto('/patrimony');
    await page.getByText('Añadir valoración', { exact: true }).press('Enter');
    const form = page.getByRole('form', { name: 'Valoración de ' + asset.name });
    const amount = form.getByLabel('Importe (' + example.currency + ')');
    const date = form.getByLabel('Fecha de valoración');
    const save = form.getByRole('button', { name: 'Guardar valoración' });
    await date.fill('2026-12-05');
    await amount.press('Enter');
    expect(saved).toHaveLength(0);
    await expect(amount).toBeFocused();
    for (const invalid of example.invalid) {
      await amount.fill(invalid);
      await save.press('Enter');
      await expect(page.getByRole('alert')).toContainText('Importe');
      expect(saved).toHaveLength(0);
      await expect(amount).toBeFocused();
      await expect(amount).toHaveAttribute('aria-invalid', 'true');
      await expect(amount).toHaveAccessibleDescription(/Importe:/);
      await expect(amount).toHaveValue(invalid);
      await expect(date).toHaveValue('2026-12-05');
    }
    for (const [valid, minor] of example.valid) {
      await date.fill('2026-12-05');
      await amount.fill(valid);
      const response = page.waitForResponse((response) => response.url().endsWith('/valuations'));
      await save.press('Enter');
      expect((await response).status()).toBe(201);
      await expect(page.getByText('Valoración guardada. El historial anterior se conserva.')).toBeVisible();
      expect(saved.at(-1)).toEqual({ valuedAt: '2026-12-05', amountMinor: minor, currency: example.currency, source: 'manual' });
    }
    await amount.fill(example.invalid[0]);
    await save.press('Enter');
    await expect(form.getByRole('alert')).toContainText('Importe');
    await expect(page.getByText('Valoración guardada. El historial anterior se conserva.')).toHaveCount(0);
    expect(saved).toHaveLength(example.valid.length);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}
