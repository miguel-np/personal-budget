import { expect, test, type Page } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';

test.beforeEach(async ({ request }) => {
  await request.post(fixtureApi + '/__test__/reset');
});

async function loadSingleCsv(page: Page): Promise<void> {
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  await page.getByLabel('Archivo CSV u OFX').setInputFiles({
    name: 'extracto-sintetico.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('date;description;amount\n2026-10-12;Movimiento de prueba sintético;12,50\n'),
  });
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.locator('.csv-controls-top').getByLabel('Formato de fecha').selectOption('iso');
  await page.locator('.csv-controls-top').getByLabel('Separador decimal').selectOption(',');
}

test('tab-delimited CSV can be mapped and previewed without writing', async ({ page, request }) => {
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  await page.getByLabel('Archivo CSV u OFX').setInputFiles({
    name: 'extracto-tab-sintetico.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('date\tdescription\tamount\n2026-10-12\tMovimiento tabulado sintético\t12,50\n'),
  });
  const controls = page.locator('.csv-controls-top');
  await expect(page.locator('.form-alert').getByText(/al previsualizar o confirmar se envían los registros normalizados a la API local/)).toBeVisible();
  await controls.getByLabel('Delimitador').selectOption('tab');
  await controls.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await controls.getByLabel('Formato de fecha').selectOption('iso');
  await controls.getByLabel('Separador decimal').selectOption(',');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();

  await expect(page.getByRole('cell', { name: 'Movimiento tabulado sintético' })).toBeVisible();
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.importPreviewCount).toBe(1);
  expect(state.commitCount).toBe(0);
});

test('CSV duplicate and invalid rows require explicit choices before read-only preview', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  await page.getByLabel('Archivo CSV u OFX').setInputFiles({
    name: 'duplicados-sinteticos.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from([
      'date;description;amount',
      '2026-10-12;Movimiento repetido sintético;12,50',
      '2026-10-12;Movimiento repetido sintético;12,50',
      '2026-13-40;Fila con fecha inválida;10,00',
    ].join('\n')),
  });
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.locator('.csv-controls-top').getByLabel('Formato de fecha').selectOption('iso');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();

  const diagnostics = page.getByRole('region', { name: 'Diagnóstico de filas CSV' });
  await expect(diagnostics).toContainText('1 filas rechazadas');
  await expect(diagnostics).toContainText('1 copias exactas');
  await expect(diagnostics).toContainText('Filas 2, 3');
  await expect(diagnostics).toContainText('Fila 4: fecha no válida');
  let state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.importPreviewCount).toBe(0);
  expect(state.commitCount).toBe(0);

  await diagnostics.getByRole('radio', { name: /Omitir las copias idénticas/ }).check();
  await diagnostics.getByRole('checkbox', { name: /Confirmo importar solo las filas válidas/ }).check();
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('cell', { name: 'Movimiento repetido sintético' })).toBeVisible();
  state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.importPreviewCount).toBe(1);
  expect(state.commitCount).toBe(0);
  expect(state.lastImportPreview.records).toHaveLength(1);
  expect(state.lastImportPreview.records[0].imported_id).toMatch(/^personal-budget-csv:[a-f0-9]{64}:copy:1$/);

  await page.getByRole('button', { name: 'Cancelar', exact: true }).press('Enter');
  const preview = page.getByRole('button', { name: 'Validar y previsualizar' });
  await expect.soft(preview).toBeFocused();
  await expect(page.getByText('Confirmación cancelada.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: /Confirmar importación/ })).toHaveCount(0);
  await expect.soft(page.locator('.form-alert').getByText(/^Previsualización:/)).toHaveCount(0);
  await expect(page.locator('.csv-controls-top').getByLabel('Cuenta destino')).toHaveValue('synthetic-account-1');
  await expect(diagnostics.getByRole('radio', { name: /Omitir las copias idénticas/ })).toBeChecked();
  await expect(diagnostics.getByRole('checkbox', { name: /Confirmo importar solo las filas válidas/ })).toBeChecked();
  state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.importPreviewCount).toBe(1);
  expect(state.commitCount).toBe(0);
});

test('ambiguous category names require an explicit mapping decision before preview', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.route('**/api/v1/categories', route => route.fulfill({ json: { data: [
    { id: 'synthetic-group-a-cafe', name: 'Café', groupId: 'group-a', isIncome: false },
    { id: 'synthetic-group-b-cafe', name: 'CAFE\u0301', groupId: 'group-b', isIncome: false },
  ] } }));
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  await page.getByLabel('Archivo CSV u OFX').setInputFiles({
    name: 'categorias-sinteticas.csv', mimeType: 'text/csv',
    buffer: Buffer.from('date;description;amount;category\n2026-10-12;Compra sintética;-12,50;Café\n2026-10-13;Cargo sintético;-3,00;\n'),
  });
  const controls = page.locator('.csv-controls-top');
  await controls.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await controls.getByLabel('Formato de fecha').selectOption('iso');
  await controls.getByLabel('Separador decimal').selectOption(',');
  const category = page.getByRole('combobox', { name: 'Categoría (opcional)', exact: true });
  await expect(category).toHaveValue('3');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('region', { name: 'Diagnóstico de filas CSV' })).toContainText('varias categorías tienen ese nombre');
  let state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.importPreviewCount).toBe(0);
  expect(state.commitCount).toBe(0);
  await category.selectOption('');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.locator('.import-panel').getByRole('cell', { name: 'Compra sintética', exact: true })).toBeVisible();
  state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.importPreviewCount).toBe(1);
  expect(state.commitCount).toBe(0);
  expect(state.lastImportPreview.records).toHaveLength(2);
  expect(state.lastImportPreview.records.every((record: { category?: string }) => record.category === undefined)).toBe(true);
});

test('partial Actual import result is retained and a second commit needs preview and manual review', async ({ page, request }) => {
  await loadSingleCsv(page);
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('cell', { name: 'Movimiento de prueba sintético' })).toBeVisible();

  await page.route('**/api/v1/import/commit', (route) => route.fulfill({
    status: 409,
    contentType: 'application/json',
    body: JSON.stringify({
      error: { code: 'IMPORT_RECONCILIATION_FAILED', message: 'La importación sintética quedó incompleta.' },
      result: { added: 1, updated: 0, errors: 1, dryRun: false },
    }),
  }));
  await page.getByRole('button', { name: 'Confirmar importación (1)' }).click();
  await expect(page.getByText(/La importación quedó incompleta. Revisa los movimientos del presupuesto/)).toBeVisible();
  await expect(page.getByText(/Último resultado parcial: 1 añadidos, 0 actualizados y 1 errores/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Confirmar importación/ })).toHaveCount(0);

  const stateBeforeReconciliation = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(stateBeforeReconciliation.commitCount).toBe(0);
  await page.getByRole('button', { name: 'Volver a previsualizar para conciliar' }).click();
  await expect(page.getByRole('cell', { name: 'Movimiento de prueba sintético' })).toBeVisible();
  const confirm = page.getByRole('button', { name: 'Confirmar importación (1)' });
  await expect(confirm).toBeDisabled();
  const reconcile = page.getByRole('button', { name: 'Volver a previsualizar para conciliar' });
  await expect(reconcile).toHaveClass(/\bprimary\b/u);
  await page.getByRole('checkbox', { name: /He revisado los movimientos del presupuesto/ }).check();
  await expect(confirm).toBeEnabled();
  await expect(confirm).toHaveClass(/\bprimary\b/u);
  await expect(reconcile).toHaveClass(/\bsecondary\b/u);

  const stateAfterReconciliation = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(stateAfterReconciliation.importPreviewCount).toBe(2);
  expect(stateAfterReconciliation.commitCount).toBe(0);
  await page.getByRole('button', { name: 'Cancelar', exact: true }).press('Enter');
  const preview = page.getByRole('button', { name: 'Volver a previsualizar para conciliar' });
  await expect(preview).toBeFocused();
  await expect(page.getByText(/Último resultado parcial: 1 añadidos, 0 actualizados y 1 errores/)).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /He revisado los movimientos del presupuesto/ })).toHaveCount(0);
  await expect(confirm).toHaveCount(0);
  const stateAfterCancel = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(stateAfterCancel.importPreviewCount).toBe(2);
  expect(stateAfterCancel.commitCount).toBe(0);

  await preview.press('Enter');
  await expect(confirm).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: /He revisado los movimientos del presupuesto/ })).not.toBeChecked();
});

test('lost commit response is treated as unknown and blocks blind resubmission', async ({ page, request }) => {
  await loadSingleCsv(page);
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('cell', { name: 'Movimiento de prueba sintético' })).toBeVisible();

  await page.route('**/api/v1/import/commit', async (route) => {
    const upstream = await route.fetch();
    expect(upstream.ok()).toBe(true);
    await route.abort('failed');
  });
  await page.getByRole('button', { name: 'Confirmar importación (1)' }).click();
  await expect(page.getByText(/No se pudo verificar la importación/)).toBeVisible();
  await expect(page.getByText(/Los cambios pueden haberse guardado/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Confirmar importación/ })).toHaveCount(0);

  const stateAfterLostResponse = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(stateAfterLostResponse.commitCount).toBe(1);

  await page.getByRole('button', { name: 'Volver a previsualizar para conciliar' }).click();
  await expect(page.getByRole('cell', { name: 'Movimiento de prueba sintético' })).toBeVisible();
  const confirm = page.getByRole('button', { name: 'Confirmar importación (1)' });
  await expect(confirm).toBeDisabled();
  await page.getByRole('checkbox', { name: /He revisado los movimientos del presupuesto/ }).check();
  await expect(confirm).toBeEnabled();

  const stateAfterReadOnlyPreview = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(stateAfterReadOnlyPreview.importPreviewCount).toBe(2);
  expect(stateAfterReadOnlyPreview.commitCount).toBe(1);
});


test('account, file and mapping controls stay locked while an import preview is pending', async ({ page, request }) => {
  await loadSingleCsv(page);
  let releasePreview!: () => void;
  const previewGate = new Promise<void>((resolve) => { releasePreview = resolve; });
  await page.route('**/api/v1/import/preview', async (route) => {
    await previewGate;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: true } }),
    });
  });

  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  const fileInput = page.getByLabel('Archivo CSV u OFX');
  await expect(fileInput).toBeDisabled();
  await expect(page.locator('.csv-controls-top').getByLabel('Cuenta destino')).toBeDisabled();
  await expect(page.locator('.csv-controls-top').getByLabel('Formato de fecha')).toBeDisabled();
  await expect(page.locator('.csv-mapping-fieldset select').first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Confirmar importación (1)' })).toHaveCount(0);

  const stateWhilePending = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(stateWhilePending.commitCount).toBe(0);
  expect(stateWhilePending.importPreviewCount).toBe(0);

  releasePreview();
  await expect(page.getByRole('cell', { name: 'Movimiento de prueba sintético' })).toBeVisible();
  await expect(fileInput).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Confirmar importación (1)' })).toBeEnabled();
  const stateAfterPreview = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(stateAfterPreview.commitCount).toBe(0);
});


test('a late file read cannot replace a more recently selected statement', async ({ page }) => {
  await page.addInitScript(() => {
    const original = File.prototype.arrayBuffer;
    let release: (() => void) | undefined;
    File.prototype.arrayBuffer = function (): Promise<ArrayBuffer> {
      if (this.name !== 'extracto-lento.csv') return original.call(this);
      return new Promise<ArrayBuffer>((resolve, reject) => {
        release = () => { void original.call(this).then(resolve, reject); };
      });
    };
    Object.defineProperty(window, '__releaseImportFileRead', {
      configurable: true,
      value: () => release?.(),
    });
  });
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  const file = page.getByLabel('Archivo CSV u OFX');
  await file.setInputFiles({
    name: 'extracto-lento.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('date;description;amount\n2026-10-12;Extracto anterior sintético;10,00\n'),
  });
  await expect.poll(() => page.evaluate(() =>
    typeof (window as Window & { __releaseImportFileRead?: () => void }).__releaseImportFileRead === 'function')).toBe(true);
  await file.setInputFiles({
    name: 'extracto-actual.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('date;description;amount\n2026-10-13;Extracto actual sintético;20,00\n'),
  });
  await expect(page.locator('.file-caption')).toContainText('extracto-actual.csv');
  await expect(page.getByText('Extracto actual sintético')).toBeVisible();

  await page.evaluate(() => (window as Window & { __releaseImportFileRead?: () => void }).__releaseImportFileRead?.());
  await expect(page.locator('.file-caption')).toContainText('extracto-actual.csv');
  await expect(page.getByText('Extracto actual sintético')).toBeVisible();
  await expect(page.getByText('Extracto anterior sintético')).toHaveCount(0);
});
