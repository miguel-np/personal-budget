import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const monthly = '/api/v1/budgets/2026-10';
const allocation = monthly + '/synthetic-food';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('a successful HTTP response without a confirmed allocation cannot announce a saved value or discard the draft', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const writes: unknown[] = [];
  let reads = 0;
  let checkingReads = 0;
  await page.route(url => url.pathname === monthly, async route => {
    reads++;
    if (writes.length === 1 && checkingReads++ === 0) {
      return route.fulfill({ status: 503, json: { error: { message: 'Consulta no disponible.' } } });
    }
    if (writes.length === 1 && checkingReads === 2) {
      const response = await route.fetch();
      const payload = await response.json();
      payload.data.month = '2026-11';
      return route.fulfill({ response, json: payload });
    }
    if (writes.length === 1 && checkingReads === 3) {
      const response = await route.fetch();
      const payload = await response.json();
      payload.data.currency = 'GBP';
      payload.data.categories[0].budgetedMinor = 60_000;
      return route.fulfill({ response, json: payload });
    }
    await route.continue();
  });
  await page.route('**' + allocation, async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) return route.fulfill({ status: 200, json: { data: { updated: false } } });
    const result = await route.fetch();
    return route.fulfill({ response: result, json: { data: {
      month: '2026-10', categoryId: 'synthetic-food', amountMinor: 60_000, updated: true,
    } } });
  });
  await page.goto('/budgets?month=2026-10');
  const budget = page.getByRole('region', { name: 'Presupuestos por categoría' });
  const row = budget.getByRole('row', { name: /Alimentación sintética/u });
  await expect(row.getByRole('cell').nth(1)).toHaveText(/500,00\s*€/u);
  await row.getByRole('button', { name: /Editar asignación/u }).press('Enter');
  const editor = budget.getByRole('form', { name: /Editar asignación de Alimentación/u });
  const field = editor.getByLabel('Nueva asignación para Alimentación sintética');
  await field.fill('600,00');
  const before = reads;
  await field.press('Enter');
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('alert')).toContainText(/No se ha podido confirmar la asignación/u);
  await expect(field).toHaveValue('600,00');
  await expect(budget.getByText('Asignación guardada en el presupuesto.', { exact: true })).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'Guardar', exact: true })).toBeDisabled();
  expect(writes).toEqual([{ amountMinor: 60_000 }]);
  expect((await (await request.get(fixture + '/__test__/state')).json()).budgetedMinor).toBe(50_000);

  const check = editor.getByRole('button', { name: 'Comprobar asignación' });
  for (let attempt = 0; attempt < 3; attempt++) {
    await check.press('Enter');
    await expect(editor.getByRole('alert')).toContainText('mediante la consulta');
    await expect(editor.getByRole('button', { name: 'Guardar', exact: true })).toBeDisabled();
    await expect(field).toHaveValue('600,00');
    expect(writes).toEqual([{ amountMinor: 60_000 }]);
  }
  await check.press('Enter');
  await expect.poll(() => reads).toBeGreaterThan(before + 3);
  await expect(row.getByRole('cell').nth(1)).toHaveText(/500,00\s*€/u);
  await expect(field).toHaveValue('600,00');
  await expect(editor.getByRole('button', { name: 'Guardar', exact: true })).toBeEnabled();
  expect(writes).toEqual([{ amountMinor: 60_000 }]);
  await editor.getByRole('button', { name: 'Guardar', exact: true }).press('Enter');
  await expect(budget.getByText('Asignación guardada en el presupuesto.', { exact: true })).toBeVisible();
  await expect(row.getByRole('cell').nth(1)).toHaveText(/600,00\s*€/u);
  expect(writes).toEqual([{ amountMinor: 60_000 }, { amountMinor: 60_000 }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a mismatched success acknowledgement is resolved by reading the actual allocation instead of submitting it again', async ({ page, request }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  let writes = 0;
  await page.route('**' + allocation, async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    writes++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    return route.fulfill({ response, json: { data: {
      month: '2026-11', categoryId: 'different-category', amountMinor: 61_000, updated: true,
    } } });
  });
  await page.goto('/budgets?month=2026-10');
  const budget = page.getByRole('region', { name: 'Presupuestos por categoría' });
  const row = budget.getByRole('row', { name: /Alimentación sintética/u });
  await expect(row.getByRole('cell').nth(1)).toHaveText(/500,00\s*€/u);
  await row.getByRole('button', { name: /Editar asignación/u }).press('Enter');
  const editor = budget.getByRole('form', { name: /Editar asignación de Alimentación/u });
  await editor.getByLabel('Nueva asignación para Alimentación sintética').fill('610,00');
  await editor.getByRole('button', { name: 'Guardar', exact: true }).press('Enter');
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('alert')).toContainText(/No se ha podido confirmar la asignación/u);
  await expect(budget.getByText('Asignación guardada en el presupuesto.', { exact: true })).toHaveCount(0);
  expect((await (await request.get(fixture + '/__test__/state')).json()).budgetedMinor).toBe(61_000);
  await editor.getByRole('button', { name: 'Comprobar asignación' }).press('Enter');
  await expect(row.getByRole('cell').nth(1)).toHaveText(/610,00\s*€/u);
  await expect(editor).toHaveCount(0);
  await expect(budget.getByText(/La consulta confirma la asignación/u)).toBeVisible();
  expect(writes).toBe(1);
});

for (const outcome of ['server error', 'timeout', 'lost response'] as const) {
  test('an uncertain allocation ' + outcome + ' requires readback before another write', async ({ page, request }) => {
    let writes = 0;
    await page.route('**' + allocation, async route => {
      if (route.request().method() !== 'PUT') return route.fallback();
      writes++;
      if (outcome === 'lost response') return route.abort('failed');
      // The write may have completed before an intermediate response failed.
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      return route.fulfill({ status: outcome === 'timeout' ? 408 : 503,
        json: { error: { message: 'Respuesta de confirmación interrumpida.' } } });
    });
    await page.goto('/budgets?month=2026-10');
    const budget = page.getByRole('region', { name: 'Presupuestos por categoría' });
    const row = budget.getByRole('row', { name: /Alimentación sintética/u });
    await row.getByRole('button', { name: /Editar asignación/u }).press('Enter');
    const editor = budget.getByRole('form', { name: /Editar asignación de Alimentación/u });
    const field = editor.getByLabel('Nueva asignación para Alimentación sintética');
    await field.fill('620,00');
    await editor.getByRole('button', { name: 'Guardar', exact: true }).press('Enter');
    await expect(editor.getByRole('alert')).toContainText(/No se ha podido confirmar la asignación/u);
    await expect(field).toHaveValue('620,00');
    await expect(editor.getByRole('button', { name: 'Guardar', exact: true })).toBeDisabled();
    await expect(budget.getByLabel('Mes del presupuesto')).toBeDisabled();
    expect(writes).toBe(1);
    const expectedMinor = outcome === 'lost response' ? 50_000 : 62_000;
    expect((await (await request.get(fixture + '/__test__/state')).json()).budgetedMinor).toBe(expectedMinor);
    await editor.getByRole('button', { name: 'Comprobar asignación' }).press('Enter');
    if (outcome === 'lost response') {
      await expect(editor.getByRole('button', { name: 'Guardar', exact: true })).toBeEnabled();
      await expect(field).toHaveValue('620,00');
      await expect(row.getByRole('cell').nth(1)).toHaveText(/500,00\s*€/u);
    } else {
      await expect(editor).toHaveCount(0);
      await expect(row.getByRole('cell').nth(1)).toHaveText(/620,00\s*€/u);
      await expect(budget.getByText(/La consulta confirma la asignación/u)).toBeVisible();
    }
    expect(writes).toBe(1);
  });
}

test('an unresolved allocation can be closed explicitly without another write or stale editing', async ({ page }) => {
  let writes = 0;
  let readMode: 'healthy' | 'fail' | 'held' = 'healthy';
  const { promise: wait, resolve: release } = Promise.withResolvers<void>();
  await page.route(url => url.pathname === monthly, async route => {
    if (readMode === 'fail') return route.fulfill({ status: 503, json: {} });
    if (readMode === 'held') await wait;
    await route.continue();
  });
  await page.route('**' + allocation, route => {
    writes++;
    return route.fulfill({ status: 200, json: { data: { updated: false } } });
  });
  await page.goto('/budgets?month=2026-10');
  const panel = page.getByRole('region', { name: 'Presupuestos por categoría' });
  const row = panel.getByRole('row', { name: /Alimentación sintética/u });
  const edit = row.getByRole('button', { name: /Editar asignación/u });
  await edit.press('Enter');
  const editor = panel.getByRole('form', { name: /Editar asignación de Alimentación/u });
  const field = editor.getByLabel('Nueva asignación para Alimentación sintética');
  await field.fill('600,00');
  await editor.getByRole('button', { name: 'Guardar', exact: true }).press('Enter');
  await expect(editor.getByRole('alert')).toContainText('No se ha podido confirmar');
  readMode = 'fail';
  await editor.getByRole('button', { name: 'Comprobar asignación' }).press('Enter');
  await expect(editor.getByRole('alert')).toContainText('mediante la consulta');
  const leave = editor.getByRole('button', { name: 'Cerrar sin comprobar' });
  await expect(leave).toBeVisible();
  await leave.press('Enter');
  const dialog = page.getByRole('alertdialog', { name: '¿Cerrar sin comprobar la asignación?' });
  await expect(dialog).toContainText('no revierte');
  await page.keyboard.press('Escape');
  await expect(leave).toBeFocused();
  await expect(field).toHaveValue('600,00');
  await expect(editor.getByRole('button', { name: 'Guardar', exact: true })).toBeDisabled();
  await leave.press('Enter');
  readMode = 'held';
  try {
    await dialog.getByRole('button', { name: 'Cerrar sin comprobar' }).click();
    await expect(editor).toHaveCount(0);
    await expect(edit).toBeDisabled();
    await expect(panel.getByText('Importes de la última consulta.', { exact: true })).toBeVisible();
    expect(writes).toBe(1);
  } finally { release(); }
  await expect(edit).toBeEnabled();
  await expect(row.getByRole('cell').nth(1)).toHaveText(/500,00\s*€/u);
  await expect(panel.getByText('Asignación guardada en el presupuesto.', { exact: true })).toHaveCount(0);
  expect(writes).toBe(1);
});

test('late uncertain receipt and readback do not move focus from another control', async ({ page }) => {
  const { promise: putWait, resolve: releasePut } = Promise.withResolvers<void>();
  const { promise: getWait, resolve: releaseGet } = Promise.withResolvers<void>();
  let writes = 0;
  await page.route('**' + allocation, async route => {
    writes++;
    await putWait;
    return route.fulfill({ status: 200, json: { data: { updated: false } } });
  });
  await page.route(url => url.pathname === monthly, async route => {
    if (writes > 0) await getWait;
    await route.continue();
  });
  await page.goto('/budgets?month=2026-10');
  const panel = page.getByRole('region', { name: 'Presupuestos por categoría' });
  await panel.getByRole('row', { name: /Alimentación sintética/u }).getByRole('button', { name: /Editar asignación/u }).press('Enter');
  const editor = panel.getByRole('form', { name: /Editar asignación de Alimentación/u });
  const field = editor.getByLabel('Nueva asignación para Alimentación sintética');
  const outside = panel.getByRole('searchbox', { name: 'Buscar categorías' });
  await field.fill('600,00');
  try {
    await field.press('Enter');
    await expect.poll(() => writes).toBe(1);
    await outside.focus();
    await expect(outside).toBeFocused();
  } finally { releasePut(); }
  await expect(editor.getByRole('alert')).toContainText('No se ha podido confirmar');
  await expect.soft(outside).toBeFocused();
  try {
    await editor.getByRole('button', { name: 'Comprobar asignación' }).press('Enter');
    await expect(editor.getByRole('button', { name: 'Comprobando…' })).toBeVisible();
    await outside.focus();
  } finally { releaseGet(); }
  await expect(editor.getByRole('button', { name: 'Guardar', exact: true })).toBeEnabled();
  await expect.soft(outside).toBeFocused();
  await expect(field).toHaveValue('600,00');
  expect(writes).toBe(1);
});
