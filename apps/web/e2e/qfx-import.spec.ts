import { expect, test } from '@playwright/test';
import { syntheticOfx } from './fixtures/synthetic-ofx.js';

const fixtureApi = 'http://127.0.0.1:3000';
const contents = syntheticOfx().toString('utf8');
test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

for (const [width, theme] of [[320, 'light'], [768, 'dark'], [1280, 'light']] as const) {
  test('compatible QFX requires explicit matching account and confirmation at ' + width + ' ' + theme, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.goto('/movements');
    await page.getByRole('button', { name: 'Importar un extracto' }).click();
    const file = page.getByLabel('Archivo CSV, OFX o QFX compatible');
    const account = page.locator('.csv-controls-top').getByLabel('Cuenta destino');
    const preview = page.getByRole('button', { name: 'Validar y previsualizar' });
    await file.setInputFiles({ name: 'extracto-sintetico.QFX', mimeType: 'application/x-qfx', buffer: Buffer.from(contents) });
    await expect(page.getByRole('region', { name: 'Resumen de validación del extracto QFX compatible' })).toContainText('1 operaciones válidas');
    await expect(preview).toBeDisabled();
    await account.selectOption('synthetic-account-2');
    await expect(page.getByText(/La divisa declarada \(EUR\) no coincide/)).toBeVisible();
    await expect(preview).toBeDisabled();
    expect((await (await request.get(fixtureApi + '/__test__/state')).json()).importPreviewCount).toBe(0);
    await account.selectOption('synthetic-account-1');
    const sent: string[] = [];
    await page.route('**/api/v1/import/*', route => {
      sent.push(route.request().postData() ?? '');
      return route.continue();
    });
    await preview.press('Enter');
    await expect(page.getByRole('cell', { name: 'Compra sintetica', exact: true })).toBeVisible();
    const pre = await (await request.get(fixtureApi + '/__test__/state')).json();
    expect(pre.commitCount).toBe(0);
    expect(pre.lastImportPreview).toMatchObject({ accountId: 'synthetic-account-1', sourceFormat: 'ofx', sourceCurrencyCode: 'EUR' });
    expect(pre.lastImportPreview.records[0]).toMatchObject({ date: '2026-10-12', amount: -1234, payee_name: 'Compra sintetica' });
    expect(pre.lastImportPreview.records[0].imported_id).toMatch(/^personal-budget-ofx:[a-f0-9]{16}$/u);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole('button', { name: 'Cancelar', exact: true }).press('Enter');
    await expect(preview).toBeFocused();
    expect((await (await request.get(fixtureApi + '/__test__/state')).json()).commitCount).toBe(0);
    await preview.press('Enter');
    await page.getByRole('button', { name: 'Confirmar importación (1)' }).press('Enter');
    await expect(page.locator('.movement-operation-notice')).toContainText('Importación QFX compatible confirmada');
    const state = await (await request.get(fixtureApi + '/__test__/state')).json();
    expect(state.importPreviewCount).toBe(2);
    expect(state.commitCount).toBe(1);
    expect(state.lastImportCommit.records).toEqual(pre.lastImportPreview.records);
    expect(sent).toHaveLength(3);
    for (const body of sent) {
      expect(body).not.toContain('OFXHEADER');
      expect(body).not.toContain('synthetic-fitid-001');
      expect(body).not.toContain('extracto-sintetico.QFX');
    }
  });
}

test('proprietary or corrected QFX is rejected locally, not interpreted as loose OFX', async ({ page, request }) => {
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  const file = page.getByLabel('Archivo CSV, OFX o QFX compatible');
  await file.setInputFiles({ name: 'unsupported.qfx', mimeType: 'application/x-qfx',
    buffer: Buffer.from(contents.replace('<NAME>', '<CORRECTFITID>synthetic-original\n<NAME>')) });
  await expect(page.getByText(/El QFX no corresponde al perfil compatible/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Validar y previsualizar' })).toBeDisabled();
  const header = 'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nSECURITY:NONE\nOLDFILEUID:' + 'A'.repeat(4100) + '\nCHARSET:1252\n\n';
  const markup = contents.slice(contents.indexOf('<OFX>')).replace('Compra sintetica', 'Compra é');
  await file.setInputFiles({ name: 'late-charset.qfx', mimeType: 'application/x-qfx', buffer: Buffer.from(header + markup, 'utf8') });
  await expect(page.getByText(/El QFX no corresponde al perfil compatible/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Validar y previsualizar' })).toBeDisabled();
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.importPreviewCount).toBe(0);
  expect(state.commitCount).toBe(0);
});

test('compatible QFX valid-only acknowledgement and uncertain commit keep the original recovery scope', async ({ page, request }) => {
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  const invalid = '<STMTTRN><DTPOSTED>20260230<TRNAMT>-1.00<FITID>invalid-synthetic<NAME>Invalid</STMTTRN>';
  await page.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({
    name: 'partially-valid.qfx', mimeType: 'application/x-qfx',
    buffer: Buffer.from(contents.replace('</BANKTRANLIST>', invalid + '</BANKTRANLIST>')),
  });
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  const preview = page.getByRole('button', { name: 'Validar y previsualizar' });
  await expect(preview).toBeDisabled();
  await page.getByRole('checkbox', { name: /Confirmo importar solo las 1 operaciones válidas/ }).check();
  await preview.click();
  await expect(page.getByRole('cell', { name: 'Compra sintetica', exact: true })).toBeVisible();
  let context = '';
  await page.route('**/api/v1/import/commit', async route => {
    context = route.request().postDataJSON().expectedMovementContext;
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort();
  });
  await page.getByRole('button', { name: 'Confirmar importación (1)' }).click();
  await expect(page.getByText(/No se pudo verificar la importación/)).toBeVisible();
  await page.route('**/api/v1/transactions?*', route => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('expectedMovementContext')) return route.continue();
    expect(params.get('accountId')).toBe('synthetic-account-1');
    expect(params.get('startDate')).toBe('2026-10-12');
    expect(params.get('endDate')).toBe('2026-10-12');
    expect(params.get('expectedMovementContext')).toBe(context);
    return route.fulfill({ json: { data: [], accountScope: { accountIds: ['synthetic-account-1'] }, pagination: { offset: 0, limit: 20, total: 0, sortBy: 'date', order: 'desc' } } });
  });
  await page.getByRole('button', { name: 'Consultar movimientos' }).click();
  await expect(page.getByText(/No se encontraron filas en esta consulta; no demuestra/)).toBeVisible();
  await expect(page.getByText('partially-valid.qfx', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Confirmar importación/ })).toHaveCount(0);
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.commitCount).toBe(1);
  expect(state.importPreviewCount).toBe(1);
});
