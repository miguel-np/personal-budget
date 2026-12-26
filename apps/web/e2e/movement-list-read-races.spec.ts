import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

test.beforeEach(async ({ page, request }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/movements');
});

function nonReads(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && request.method() !== 'GET') calls.push(request.method() + ' ' + path);
  });
  return calls;
}

async function beginTransfer(page: Page) {
  await page.getByRole('button', { name: 'Registrar un traspaso' }).click();
  const panel = page.locator('form.tool-panel').filter({ has: page.getByRole('heading', { name: 'Traspaso entre cuentas' }) });
  await expect(panel).toBeVisible();
  await panel.getByLabel('Cuenta de origen').selectOption('synthetic-account-1');
  await panel.getByLabel('Cuenta de destino').selectOption('synthetic-account-transfer-eur');
  await panel.getByLabel(/Importe positivo/).fill('25,50');
  await panel.getByLabel('Notas (opcional)', { exact: true }).fill('Traspaso sintético pendiente');
  return panel;
}

async function beginImport(page: Page) {
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  const panel = page.locator('.import-panel');
  await expect(panel).toBeVisible();
  await panel.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({
    name: 'extracto-pendiente-sintetico.csv', mimeType: 'text/csv',
    buffer: Buffer.from('date;description;amount\n2026-10-12;Extracto pendiente sintético;12,50\n'),
  });
  await panel.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await panel.getByLabel('Formato de fecha').selectOption('iso');
  await panel.getByLabel('Separador decimal').selectOption(',');
  return panel;
}

async function searchHistory(page: Page): Promise<void> {
  const section = page.getByRole('region', { name: 'Transacciones' });
  const result = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/v1/transactions' && url.searchParams.get('search') === 'super';
  });
  const search = section.getByRole('searchbox', { name: 'Buscar' });
  await search.fill('super');
  expect((await result).ok()).toBe(true);
  await expect(section.locator('.transactions-table').getByText('Supermercado sintético', { exact: true })).toBeVisible();
  await expect(search).toHaveValue('super');
  await expect(search).toBeFocused();
}

for (const kind of ['transfer', 'import'] as const) {
  test('a late ' + kind + ' preview after searching cannot authorize a commit', async ({ page, request }) => {
    const calls = nonReads(page);
    const gate = Promise.withResolvers<void>();
    const arrived = Promise.withResolvers<void>();
    const path = kind === 'transfer' ? '/api/v1/transfers/preview' : '/api/v1/import/preview';
    await page.route('**' + path, async route => {
      const upstream = await route.fetch();
      expect(upstream.ok()).toBe(true);
      arrived.resolve();
      await gate.promise;
      await route.fulfill({ response: upstream });
    }, { times: 1 });

    const panel = kind === 'transfer' ? await beginTransfer(page) : await beginImport(page);
    const preview = panel.getByRole('button', { name: kind === 'transfer' ? 'Previsualizar transferencia' : 'Validar y previsualizar' });
    const confirm = panel.getByRole('button', { name: kind === 'transfer' ? 'Confirmar transferencia' : 'Confirmar importación (1)' });
    try {
      await preview.click();
      await arrived.promise;
      await searchHistory(page);
      await expect(panel).toBeVisible();
      await expect(confirm).toHaveCount(0);
      expect(calls).toEqual(['POST ' + path]);
      gate.resolve();
      await expect(preview).toBeEnabled();
      await expect(confirm).toHaveCount(0);
      if (kind === 'transfer') {
        await expect(panel.getByLabel('Notas (opcional)', { exact: true })).toHaveValue('Traspaso sintético pendiente');
      } else {
        await expect(panel.locator('.file-caption strong')).toHaveText('extracto-pendiente-sintetico.csv');
      }
      // Only a new explicit review can make the confirmation available again.
      expect(calls).toEqual(['POST ' + path]);
      await preview.click();
      await expect(confirm).toBeEnabled();
      expect(calls).toEqual(['POST ' + path, 'POST ' + path]);
      const state = await (await request.get(fixture + '/__test__/state')).json();
      expect(kind === 'transfer' ? state.transferPreviewCount : state.importPreviewCount).toBe(2);
      expect(state.transferCommitCount).toBe(0);
      expect(state.commitCount).toBe(0);
    } finally { gate.resolve(); }
  });
}

for (const outcome of ['partial', 'unknown'] as const) {
  test('an import commit resolving ' + outcome + ' during history search still requires reconciliation', async ({ page, request }) => {
    const calls = nonReads(page);
    const panel = await beginImport(page);
    await panel.getByRole('button', { name: 'Validar y previsualizar' }).click();
    const confirm = panel.getByRole('button', { name: 'Confirmar importación (1)' });
    await expect(confirm).toBeEnabled();
    const gate = Promise.withResolvers<void>();
    const arrived = Promise.withResolvers<void>();
    await page.route('**/api/v1/import/commit', async route => {
      if (outcome === 'unknown') {
        // Only the isolated fixture is written; simulate a lost browser response.
        const upstream = await route.fetch();
        expect(upstream.ok()).toBe(true);
      }
      arrived.resolve();
      await gate.promise;
      if (outcome === 'unknown') await route.abort('failed');
      else await route.fulfill({
        status: 409,
        json: {
          error: { code: 'IMPORT_RECONCILIATION_FAILED', message: 'La importación sintética quedó incompleta.' },
          result: { added: 1, updated: 0, errors: 1, dryRun: false },
        },
      });
    }, { times: 1 });

    try {
      await confirm.click();
      await arrived.promise;
      await searchHistory(page);
      await expect(panel).toBeVisible();
      await expect(confirm).toHaveCount(0);
      expect(calls).toEqual(['POST /api/v1/import/preview', 'POST /api/v1/import/commit']);
      gate.resolve();
      if (outcome === 'partial') {
        await expect(panel.getByText(/Último resultado parcial: 1 añadidos, 0 actualizados y 1 errores/)).toBeVisible();
      } else {
        await expect(panel.getByText(/Los cambios pueden haberse guardado/)).toBeVisible();
      }
      await expect(panel.getByRole('group', { name: 'Recuperación tras resultado ' + (outcome === 'partial' ? 'parcial' : 'incierto') })).toBeVisible();
      await expect(confirm).toHaveCount(0);
      await expect(panel.locator('.file-caption strong')).toHaveText('extracto-pendiente-sintetico.csv');
      expect(calls).toEqual(['POST /api/v1/import/preview', 'POST /api/v1/import/commit']);
      await panel.getByRole('button', { name: 'Volver a previsualizar para conciliar' }).click();
      await expect(confirm).toBeDisabled();
      const review = panel.getByRole('checkbox', { name: /He revisado los movimientos del presupuesto/ });
      await expect(review).not.toBeChecked();
      await review.check();
      await expect(confirm).toBeEnabled();
      expect(calls).toEqual(['POST /api/v1/import/preview', 'POST /api/v1/import/commit', 'POST /api/v1/import/preview']);
      const state = await (await request.get(fixture + '/__test__/state')).json();
      expect(state.importPreviewCount).toBe(2);
      expect(state.commitCount).toBe(outcome === 'unknown' ? 1 : 0);
    } finally { gate.resolve(); }
  });
}

test('changing a non-search list filter does not restore the transfer draft or its confirmation', async ({ page, request }) => {
  const calls = nonReads(page);
  const panel = await beginTransfer(page);
  await panel.getByRole('button', { name: 'Previsualizar transferencia' }).click();
  await expect(panel.getByRole('button', { name: 'Confirmar transferencia' })).toBeVisible();
  await searchHistory(page);
  await expect(panel.getByLabel('Notas (opcional)', { exact: true })).toHaveValue('Traspaso sintético pendiente');
  const section = page.getByRole('region', { name: 'Transacciones' });
  await section.locator('.movement-filter-details > summary').click();
  const result = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/v1/transactions' && url.searchParams.get('accountId') === 'synthetic-account-1';
  });
  await section.getByRole('group', { name: 'Filtros de esta lista' }).getByRole('combobox', { name: 'Cuenta', exact: true }).selectOption('synthetic-account-1');
  expect((await result).ok()).toBe(true);
  await expect(section.getByRole('button', { name: 'Registrar un traspaso' })).toBeVisible();
  await expect(panel).toHaveCount(0);
  await section.getByRole('button', { name: 'Registrar un traspaso' }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByLabel('Notas (opcional)', { exact: true })).toHaveValue('');
  await expect(panel.getByRole('button', { name: 'Confirmar transferencia' })).toHaveCount(0);
  const state = await (await request.get(fixture + '/__test__/state')).json();
  expect(state.transferPreviewCount).toBe(1);
  expect(state.transferCommitCount).toBe(0);
  expect(calls).toEqual(['POST /api/v1/transfers/preview']);
});
