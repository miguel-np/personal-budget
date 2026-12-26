import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

async function searchOnly(page: Page, whilePending?: () => void): Promise<void> {
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  await page.route(/\/api\/v1\/transactions\?/u, async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('search') === 'super') {
      entered();
      await waiting;
    }
    await route.continue();
  });
  const section = page.getByRole('region', { name: 'Transacciones' });
  const search = section.getByRole('searchbox', { name: 'Buscar' });
  try {
    await search.fill('super');
    await started;
    await expect(section.getByText('Actualizando movimientos…', { exact: true })).toBeVisible();
    await expect(search).toBeFocused();
    // Pending history must not leave the old result set writable or visible.
    await expect(section.locator('.transactions-table')).toHaveCount(0);
    whilePending?.();
    release();
    await expect(section.locator('.transactions-table')).toBeVisible();
    await expect(section.locator('.transactions-table').getByText('Supermercado sintético', { exact: true })).toBeVisible();
    await expect(section.getByText('Actualizando movimientos…', { exact: true })).toHaveCount(0);
    await expect(search).toHaveValue('super');
    await expect(search).toBeFocused();
  } finally { release(); }
}

function nonReadRequests(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith('/api/') && request.method() !== 'GET') calls.push(request.method() + ' ' + pathname);
  });
  return calls;
}

test('searching the history keeps the transfer draft but requires a fresh explicit review', async ({ page, request }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const calls = nonReadRequests(page);
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Registrar un traspaso' }).click();
  const panel = page.locator('form.tool-panel').filter({ has: page.getByRole('heading', { name: 'Traspaso entre cuentas' }) });
  await expect(panel).toBeVisible();
  const source = panel.getByLabel('Cuenta de origen');
  const destination = panel.getByLabel('Cuenta de destino');
  const amount = panel.getByLabel(/Importe positivo/);
  const notes = panel.getByLabel('Notas (opcional)', { exact: true });
  const date = panel.getByLabel('Fecha', { exact: true });
  await source.selectOption('synthetic-account-1');
  await destination.selectOption('synthetic-account-transfer-eur');
  await amount.fill('25,50');
  await notes.fill('Borrador sintético de traspaso');
  const initialDate = await date.inputValue();
  await panel.getByRole('button', { name: 'Previsualizar transferencia' }).click();
  const confirm = panel.getByRole('button', { name: 'Confirmar transferencia' });
  await expect(confirm).toBeVisible();
  const before = await (await request.get(fixture + '/__test__/state')).json();
  expect(before.transferPreviewCount).toBe(1);
  expect(before.transferCommitCount).toBe(0);
  expect(before.lastTransferPayload).toMatchObject({
    sourceAccountId: 'synthetic-account-1', destinationAccountId: 'synthetic-account-transfer-eur',
    amountMinor: 2550, date: initialDate, notes: 'Borrador sintético de traspaso',
  });

  // Search changes only the displayed history. Keep raw fields, never the old confirmation.
  await searchOnly(page);
  await expect(panel, 'transfer draft still open after checked list read').toBeVisible();
  {
    await expect(source).toHaveValue('synthetic-account-1');
    await expect(destination).toHaveValue('synthetic-account-transfer-eur');
    await expect(amount).toHaveValue('25,50');
    await expect(notes).toHaveValue('Borrador sintético de traspaso');
    await expect(date).toHaveValue(initialDate);
    await expect(confirm, 'earlier confirmation is no longer available').toHaveCount(0);
    const invalidated = await (await request.get(fixture + '/__test__/state')).json();
    expect(invalidated.transferPreviewCount).toBe(1);
    expect(invalidated.transferCommitCount).toBe(0);
    await panel.getByRole('button', { name: 'Previsualizar transferencia' }).click();
    await expect(confirm, 'fresh explicitly requested review').toBeVisible();
  }
  const after = await (await request.get(fixture + '/__test__/state')).json();
  expect(after.transferPreviewCount).toBe(2);
  expect(after.transferCommitCount).toBe(0);
  expect(after.lastTransferPayload).toEqual(before.lastTransferPayload);
  expect(calls).toEqual(Array(2).fill('POST /api/v1/transfers/preview'));
});

test('searching the history keeps the CSV draft but requires a fresh explicit review', async ({ page, request }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const calls = nonReadRequests(page);
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  const panel = page.locator('.import-panel');
  await expect(panel).toBeVisible();
  await panel.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({
    name: 'borrador-lista-sintetico.csv', mimeType: 'text/csv',
    buffer: Buffer.from('date;description;amount\n2026-10-12;Borrador sintético de importación;12,50\n'),
  });
  await panel.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await panel.getByLabel('Formato de fecha').selectOption('iso');
  await panel.getByLabel('Separador decimal').selectOption(',');
  await panel.getByRole('button', { name: 'Validar y previsualizar' }).click();
  const confirm = panel.getByRole('button', { name: 'Confirmar importación (1)' });
  await expect(confirm).toBeVisible();
  const before = await (await request.get(fixture + '/__test__/state')).json();
  expect(before.importPreviewCount).toBe(1);
  expect(before.commitCount).toBe(0);
  expect(before.lastImportPreview.records).toHaveLength(1);

  // Keep the file and mapping, but invalidate the earlier review.
  await searchOnly(page);
  await expect(panel, 'import draft stays open after checked list read').toBeVisible();
  {
    await expect(panel.locator('.file-caption strong')).toHaveText('borrador-lista-sintetico.csv');
    await expect(panel.getByLabel('Cuenta destino')).toHaveValue('synthetic-account-1');
    await expect(panel.getByLabel('Formato de fecha')).toHaveValue('iso');
    await expect(panel.getByLabel('Separador decimal')).toHaveValue(',');
    await expect(confirm, 'earlier confirmation is no longer available').toHaveCount(0);
    const invalidated = await (await request.get(fixture + '/__test__/state')).json();
    expect(invalidated.importPreviewCount).toBe(1);
    expect(invalidated.commitCount).toBe(0);
    await panel.getByRole('button', { name: 'Validar y previsualizar' }).click();
    await expect(confirm, 'fresh explicitly requested review').toBeVisible();
  }
  const after = await (await request.get(fixture + '/__test__/state')).json();
  expect(after.importPreviewCount).toBe(2);
  expect(after.commitCount).toBe(0);
  expect(after.lastImportPreview).toEqual(before.lastImportPreview);
  expect(calls).toEqual(Array(2).fill('POST /api/v1/import/preview'));
});

for (const outcome of ['changed', 'unavailable'] as const) {
  test('search does not reveal a transfer draft when the budget is ' + outcome, async ({ page, request }) => {
    const reset = await request.post(fixture + '/__test__/reset');
    await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
    let active = 'a'.repeat(64);
    let unavailable = false;
    let budgetReads = 0;
    await page.route('**/api/v1/budgets', async route => {
      budgetReads += 1;
      await route.fulfill(unavailable
        ? { status: 503, json: { error: 'Synthetic unavailable' } }
        : { status: 200, json: { data: [{ key: active, active: true }], movementContext: active === 'a'.repeat(64) ? 'c'.repeat(64) : 'd'.repeat(64) } });
    });
    const calls = nonReadRequests(page);
    await page.goto('/movements');
    await page.getByRole('button', { name: 'Registrar un traspaso' }).click();
    const panel = page.locator('form.tool-panel').filter({ has: page.getByRole('heading', { name: 'Traspaso entre cuentas' }) });
    await expect(panel).toBeVisible();
    await panel.getByLabel('Notas (opcional)', { exact: true }).fill('No mostrar entre presupuestos');
    const before = budgetReads;
    if (outcome === 'changed') active = 'b'.repeat(64);
    unavailable = outcome === 'unavailable';
    await searchOnly(page, () => expect(budgetReads).toBe(before));
    await expect(page.getByRole('alert')).toContainText(outcome === 'changed'
      ? 'El presupuesto activo cambió.' : 'No se pudo comprobar el presupuesto.');
    await expect(panel).toHaveCount(0);
    expect(budgetReads).toBe(before + 1);
    expect(calls).toEqual([]);

    // A different activation requires an explicit reload; a transient failure
    // can be retried only in the same original context. Neither restores the old draft.
    unavailable = false;
    if (outcome === 'changed') await page.getByRole('button', { name: 'Recargar aplicación' }).press('Enter');
    await page.getByRole('button', { name: 'Registrar un traspaso' }).click();
    await expect(panel).toBeVisible();
    await expect(panel.getByLabel('Notas (opcional)', { exact: true })).toHaveValue('');
    await expect(panel.getByRole('button', { name: 'Confirmar transferencia' })).toHaveCount(0);
    expect(calls).toEqual([]);
  });
}
