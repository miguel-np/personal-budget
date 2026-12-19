import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const transactions = (url: string | URL) => {
  const request = new URL(url);
  return request.pathname === '/api/v1/transactions' && request.searchParams.get('limit') === '200';
};

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

async function openAnnexPreview(page: Page) {
  const panel = page.getByRole('region', { name: 'Exportación de informes' });
  await panel.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
  const preview = panel.getByRole('region', { name: 'Previsualización de exportación del informe' });
  await preview.getByRole('checkbox', { name: /Incluir anexo/ }).check();
  return { panel, preview };
}

async function delayFirstAnnexPage(page: Page) {
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  await page.route(transactions, async route => {
    calls.push(route.request().url());
    if (calls.length > 1) return route.continue();
    try {
      await wait;
      // A stale export would request another page instead of stopping here.
      await route.fulfill({ json: { data: [{ id: 'primer-movimiento-sintético' }], pagination: { total: 2 } } });
    } catch { /* The browser may already have canceled the request. */ }
  });
  return { release, calls };
}

test('canceling an Excel annex aborts the pending request and allows a new export', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const pending = await delayFirstAnnexPage(page);
  const downloads: string[] = [];
  page.on('download', file => { downloads.push(file.suggestedFilename()); });
  await page.goto('/reports');
  const { panel, preview } = await openAnnexPreview(page);
  try {
    await preview.getByRole('button', { name: 'Descargar libro Excel (XLSX)' }).press('Enter');
    await expect.poll(() => pending.calls.length).toBe(1);
    const aborted = page.waitForEvent('requestfailed', { predicate: entry => transactions(entry.url()) });
    await preview.getByRole('button', { name: 'Cancelar' }).press('Enter');
    await aborted;
    const prepare = panel.getByRole('button', { name: 'Preparar exportación del informe' });
    await expect(prepare).toBeFocused();
    await expect(panel.getByRole('status')).toContainText('No se ha creado ningún archivo.');
    await expect(preview).toHaveCount(0);
    pending.release();
    expect(downloads).toEqual([]);

    const next = await openAnnexPreview(page);
    const [download] = await Promise.all([
      page.waitForEvent('download'), next.preview.getByRole('button', { name: 'Descargar libro Excel (XLSX)' }).press('Enter'),
    ]);
    expect(await download.failure()).toBeNull();
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/u);
    expect(pending.calls.map(url => new URL(url).searchParams.get('offset'))).toEqual(['0', '0']);
    expect(downloads).toEqual([download.suggestedFilename()]);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  } finally { pending.release(); }
});

test('leaving reports closes only the print window reserved for the pending annex', async ({ page, context }) => {
  const pending = await delayFirstAnnexPage(page);
  const other = await context.newPage();
  await page.goto('/reports');
  const { preview } = await openAnnexPreview(page);
  try {
    const [popup] = await Promise.all([
      page.waitForEvent('popup'), preview.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter'),
    ]);
    await expect.poll(() => pending.calls.length).toBe(1);
    await expect(popup.getByText('Preparando el anexo de movimientos localmente…')).toBeVisible();
    const aborted = page.waitForEvent('requestfailed', { predicate: entry => transactions(entry.url()) });
    const closed = popup.waitForEvent('close');
    await page.getByRole('link', { name: 'personal-budget, ir al resumen' }).press('Enter');
    await Promise.all([aborted, closed]);
    await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
    pending.release();
    expect(other.isClosed()).toBe(false);
    expect(context.pages()).toHaveLength(2);
    expect(pending.calls).toHaveLength(1);
  } finally { pending.release(); }
});

test('changing the report period invalidates the consented annex and resets its preview', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  const pending = await delayFirstAnnexPage(page);
  const downloads: string[] = [];
  page.on('download', file => { downloads.push(file.suggestedFilename()); });
  await page.goto('/reports');
  const { panel, preview } = await openAnnexPreview(page);
  try {
    await preview.getByRole('button', { name: 'Descargar libro Excel (XLSX)' }).press('Enter');
    await expect.poll(() => pending.calls.length).toBe(1);
    expect(new URL(pending.calls[0]).searchParams.get('startDate')).toBe('2026-12-01');
    await page.getByText('Cambiar periodo', { exact: true }).click();
    const aborted = page.waitForEvent('requestfailed', { predicate: entry => transactions(entry.url()) });
    await page.getByLabel('Selecciona un mes').fill('2026-11');
    await aborted;
    await expect(page.locator('.report-context')).toContainText('1 nov 2026 a 30 nov 2026');
    await expect(preview).toHaveCount(0);
    pending.release();
    await panel.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
    await expect(preview.getByRole('checkbox', { name: /Incluir anexo/ })).not.toBeChecked();
    expect(pending.calls).toHaveLength(1);
    expect(downloads).toEqual([]);
  } finally { pending.release(); }
});

test('saving a different account scope aborts a pending annex and requires new confirmation', async ({ page, request }) => {
  // The shared fixture does not include scope metadata in report summaries; mirror the real API contract here.
  await page.route('**/api/v1/reports/summary?*', async route => {
    const response = await route.fetch();
    const [payload, { data: scope }] = await Promise.all([
      response.json(), request.get(fixture + '/api/v1/preferences/accounts').then(reply => reply.json()),
    ]);
    await route.fulfill({ response, json: { data: { ...payload.data, accountScope: {
      mode: scope.mode, accountIds: scope.activeAccountIds, accountNames: scope.accountNames, label: scope.label,
    } } } });
  });
  const pending = await delayFirstAnnexPage(page);
  const downloads: string[] = [];
  page.on('download', file => { downloads.push(file.suggestedFilename()); });
  await page.goto('/reports');
  const { preview } = await openAnnexPreview(page);
  try {
    await preview.getByRole('button', { name: 'Descargar libro Excel (XLSX)' }).press('Enter');
    await expect.poll(() => pending.calls.length).toBe(1);
    expect(new URL(pending.calls[0]).searchParams.has('accountId')).toBe(false);

    await page.getByLabel('Seleccionar cuentas').check();
    await page.getByRole('group', { name: 'Cuentas seleccionadas para análisis' })
      .getByRole('checkbox', { name: 'Cuenta sintética secundaria' }).check();
    await expect(preview.getByRole('button', { name: 'Cancelar' })).toBeVisible();
    const aborted = page.waitForEvent('requestfailed', { predicate: entry => transactions(entry.url()) });
    await page.getByRole('button', { name: 'Guardar ámbito' }).click();
    await aborted;
    await expect(page.locator('.report-context')).toContainText('Cuentas seleccionadas: Cuenta sintética secundaria');
    await expect(preview).toHaveCount(0);
    pending.release();
    expect(pending.calls).toHaveLength(1);
    expect(downloads).toEqual([]);

    const next = await openAnnexPreview(page);
    const [download] = await Promise.all([
      page.waitForEvent('download'), next.preview.getByRole('button', { name: 'Descargar libro Excel (XLSX)' }).press('Enter'),
    ]);
    expect(await download.failure()).toBeNull();
    expect(downloads).toEqual([download.suggestedFilename()]);
    expect(pending.calls.map(url => new URL(url).searchParams.get('accountId'))).toEqual([null, 'synthetic-account-2']);
  } finally { pending.release(); }
});
