import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('budget scope and month are visible without scrolling at a narrow width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/budgets');
  const heading = page.getByRole('heading', { name: 'Presupuestos', level: 1, exact: true });
  await expect(heading).toBeVisible();
  await expect(page.getByText('Consulta las asignaciones y los gastos del presupuesto completo, sin el filtro de cuentas.')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('status').filter({ hasText: /^Conexión local$/ })).toBeVisible();
  const budget = page.getByRole('region', { name: 'Presupuestos por categoría' });
  await expect(budget.getByRole('heading', { level: 2, name: 'Presupuestos por categoría' })).toHaveCount(1);
  const month = budget.getByLabel('Mes del presupuesto');
  await expect(month).toBeInViewport({ ratio: 1 });
  await heading.focus();
  await page.keyboard.press('Tab');
  await expect(month).toBeFocused();
});

test('budget filters and contextual help work by keyboard at a narrow width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/budgets');
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect(page.getByRole('columnheader', { name: 'Disponible' })).toBeVisible();
    const search = page.getByRole('searchbox', { name: 'Buscar categorías' });
    await search.fill('sin coincidencia');
    await expect(page.getByRole('heading', { name: 'No hay categorías con estos filtros' })).toBeVisible();
    await page.getByRole('button', { name: 'Limpiar filtros' }).press('Enter');
    await expect(search).toHaveValue('');
    const helper = page.getByText('Cómo interpretar los importes', { exact: true });
    await helper.press('Enter');
    await expect(page.getByText(/puede incluir arrastres/)).toBeVisible();
    await helper.press('Enter');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  const action = page.getByRole('button', { name: /Editar asignación de Alimentación/ });
  await action.press('Enter');
  await expect(page.getByLabel('Nueva asignación para Alimentación sintética')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(action).toBeFocused();
});

test('a rejected allocation keeps the draft, the category and its period visible', async ({ page, request }) => {
  const writes: unknown[] = [];
  await page.route(/\/api\/v1\/budgets\/[^/]+\/[^/]+$/, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    writes.push(route.request().postDataJSON());
    if (writes.length !== 1) return route.fallback();
    return route.fulfill({ status: 400, json: { error: { code: 'INVALID_CATEGORY', message: 'La API rechazó la asignación.' } } });
  });
  await page.goto('/budgets');
  await page.getByRole('button', { name: /Editar asignación de Alimentación/ }).click();
  const editor = page.getByRole('form', { name: /Editar asignación de Alimentación/ });
  const field = editor.getByLabel('Nueva asignación para Alimentación sintética');
  await expect(field).toHaveAccessibleDescription(/1234,56/u);
  for (const invalid of ['', '-3', '1..2,00', '1,2.50', '1 2', '1€2', '1e2', '0x10', '1,234', '1000000000000,01']) {
    await field.fill(invalid);
    await editor.getByRole('button', { name: 'Guardar', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('escribe los miles sin separar (por ejemplo, 1000 o 1234,56)');
    await expect(field).toHaveValue(invalid);
    await expect(field).toBeFocused();
    expect(writes).toEqual([]);
  }
  await field.fill('1.234,56');
  await field.press('Enter');
  await expect(editor.getByRole('alert')).toContainText('La API rechazó la asignación');
  await expect(field).toHaveValue('1.234,56');
  await expect(editor.getByText('El importe se guardará en el presupuesto para el mes ' + await page.getByLabel('Mes del presupuesto').inputValue() + '.')).toBeVisible();
  await expect(page.getByRole('rowheader', { name: /Alimentación sintética/ })).toBeVisible();
  expect((await (await request.get(fixture + '/__test__/state')).json()).budgetedMinor).toBe(50_000);
  await field.press('Enter');
  await expect(page.getByText('Asignación guardada en el presupuesto.')).toBeVisible();
  expect((await (await request.get(fixture + '/__test__/state')).json()).budgetedMinor).toBe(123_456);
  expect(writes).toEqual([{ amountMinor: 123_456 }, { amountMinor: 123_456 }]);
});

test('a saved allocation keeps the previous figures labeled until the monthly retry succeeds', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const monthly = '/api/v1/budgets/2026-10';
  let rejectNextRead = false;
  let writes = 0;
  await page.route('**' + monthly + '/synthetic-food', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    writes++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    rejectNextRead = true;
    return route.fulfill({ response });
  });
  await page.route((url) => url.pathname === monthly, async (route) => {
    if (!rejectNextRead) return route.continue();
    rejectNextRead = false;
    return route.fulfill({ status: 503, json: { error: { message: 'No se pudo actualizar este mes.' } } });
  });

  await page.goto('/budgets?month=2026-10');
  const budget = page.getByRole('region', { name: 'Presupuestos por categoría', exact: true });
  const row = budget.getByRole('row', { name: /Alimentación sintética/ });
  const assigned = row.getByRole('cell').nth(1);
  const edit = row.getByRole('button', { name: /Editar asignación de Alimentación/ });
  await expect(assigned).toHaveText(/500,00\s*€/u);
  await edit.press('Enter');
  const field = budget.getByLabel('Nueva asignación para Alimentación sintética');
  await field.fill('600,00');
  await field.press('Enter');

  const failed = budget.getByRole('alert').filter({ hasText: 'No se ha podido consultar el presupuesto' });
  await expect(failed).toBeVisible();
  await expect(budget.getByText('Asignación guardada en el presupuesto.')).toBeVisible();
  await expect(budget.getByText('Importes de la última consulta.', { exact: true })).toBeVisible();
  await expect(assigned).toHaveText(/500,00\s*€/u);
  await expect(edit).toBeDisabled();

  await failed.getByRole('button', { name: 'Reintentar' }).press('Enter');
  await expect(assigned).toHaveText(/600,00\s*€/u);
  await expect(edit).toBeEnabled();
  await expect(budget.getByText('Importes de la última consulta.', { exact: true })).toHaveCount(0);
  await expect(failed).toHaveCount(0);
  expect(writes).toBe(1);
});

test('puts money to assign first and keeps category balances and delayed months distinct', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  const amounts: Record<string, number | null> = {
    '2026-01': 10000, '2026-02': null, '2026-03': 0, '2026-04': -10000,
  };
  await page.route(url => /^\/api\/v1\/budgets\/2026-0[1-4]$/u.test(url.pathname), async route => {
    const month = new URL(route.request().url()).pathname.split('/').at(-1)!;
    if (month === '2026-02') await wait;
    const response = await route.fetch();
    const payload = await response.json();
    const spent = month === '2026-04' ? 62500 : 25000;
    Object.assign(payload.data.totals, { toBudgetMinor: amounts[month], totalBudgetedMinor: 50000, totalSpentMinor: spent, totalBalanceMinor: 17500 });
    payload.data.presentation = { budgetMode: 'tracking', assignedMinor: 50000, netSpentMinor: spent };
    Object.assign(payload.data.categories[0], { availableMinor: -1500, budgetedMinor: 50000, spentMinor: 25000 });
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/budgets?month=2026-01');
  const summary = page.locator('.budget-month-summary');
  const lead = summary.locator('dl > div').first();
  await expect(lead).toContainText('Por asignar');
  await expect(lead.locator('dd').first()).toHaveText(/100,00\s*€/u);
  await expect(summary).toContainText(/Saldo del presupuesto\s*175,00/u);
  await expect(summary.getByRole('progressbar', { name: 'Consumo de la asignación del mes: 50 %' })).toHaveAttribute('value', '50');
  const negative = page.getByLabel('Solo con saldo negativo');
  await negative.press('Space');
  await expect(negative).toBeFocused();
  await expect(page.getByText('1 categoría en negativo')).toBeVisible();
  const edit = page.getByRole('button', { name: /Editar asignación de Alimentación/ });
  await edit.press('Enter');
  await expect(page.getByLabel('Nueva asignación para Alimentación sintética')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(edit).toBeFocused();
  const month = page.getByLabel('Mes del presupuesto');
  await month.fill('2026-02');
  await expect(summary).toHaveCount(0);
  release();
  await expect(lead).toContainText('Desconocido');
  await month.fill('2026-03');
  await expect(lead.locator('dd').first()).toHaveText(/^0,00\s*€$/u);
  await month.fill('2026-04');
  await expect(lead.locator('dd').first()).toHaveText(/^-100,00\s*€$/u);
  await expect(lead).toContainText('superan el dinero disponible');
  const consumption = summary.locator('.budget-month-consumption');
  await expect(consumption).toContainText('125 %');
  await expect(consumption.locator('progress')).toHaveAttribute('aria-hidden', 'true');
  await expect(consumption.getByRole('progressbar')).toHaveCount(0);
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

test('only an explicit discard replaces an unsaved allocation when switching category or month', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const monthlyReads: string[] = [];
  const { promise: otherMonth, resolve: releaseMonth } = Promise.withResolvers<void>();
  const writes: string[] = [];
  page.on('request', (entry) => {
    const path = new URL(entry.url()).pathname;
    if (path.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method());
    if (/^\/api\/v1\/budgets\/\d{4}-\d{2}$/u.test(path)) monthlyReads.push(path);
  });
  await page.route(url => /^\/api\/v1\/budgets\/\d{4}-\d{2}$/u.test(url.pathname), async (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/2026-11')) await otherMonth;
    const response = await route.fetch();
    const payload = await response.json();
    const food = payload.data.categories.find((category: { categoryId: string }) => category.categoryId === 'synthetic-food');
    payload.data.categories.push({ ...food, categoryId: 'editorial-synthetic-trip', categoryName: 'Viajes de ejemplo', budgetedMinor: 12500 });
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/budgets?month=2026-10');
  const current = page.getByRole('button', { name: /Editar asignación de Alimentación/ });
  const other = page.getByRole('button', { name: 'Editar asignación de Viajes de ejemplo', exact: true });
  const month = page.getByLabel('Mes del presupuesto');
  const dialog = page.getByRole('alertdialog', { name: '¿Descartar los cambios de asignación?' });
  const cancel = dialog.getByRole('button', { name: 'Cancelar', exact: true });
  const discard = dialog.getByRole('button', { name: 'Descartar cambios' });
  const nextAmount = page.getByLabel('Nueva asignación para Viajes de ejemplo');
  await current.press('Enter');
  await other.press('Enter');
  await expect(nextAmount).toHaveValue('125,00');
  await expect(dialog).toHaveCount(0);
  await nextAmount.fill('125.00');
  await current.press('Enter');
  await expect(dialog).toHaveCount(0);
  const amount = page.getByLabel('Nueva asignación para Alimentación sintética');
  const readsBeforeChange = monthlyReads.length;
  await amount.fill('1.234');
  await page.getByRole('form', { name: /Editar asignación de Alimentación/u }).getByRole('button', { name: 'Guardar', exact: true }).press('Enter');
  const error = page.getByRole('alert').filter({ hasText: 'Introduce una asignación válida' });
  await expect(error).toBeVisible();
  expect(writes).toEqual([]);
  await current.press('Enter');
  await expect(amount).toBeFocused();
  await expect(amount).toHaveValue('1.234');
  await expect(error).toBeVisible();
  await expect(dialog).toHaveCount(0);

  await other.press('Enter');
  await expect(cancel).toBeFocused();
  await cancel.press('Enter');
  await expect(other).toBeFocused();
  await expect(amount).toHaveValue('1.234');
  await expect(error).toBeVisible();

  await month.fill('2026-11');
  await expect(cancel).toBeFocused();
  await expect(month).toHaveValue('2026-10');
  expect(monthlyReads).toHaveLength(readsBeforeChange);
  await page.keyboard.press('Escape');
  await expect(month).toBeFocused();
  await expect(month).toHaveValue('2026-10');
  await expect(amount).toHaveValue('1.234');
  expect(monthlyReads).toHaveLength(readsBeforeChange);
  expect(writes).toEqual([]);

  await expect(error).toBeVisible();
  await other.press('Enter');
  await discard.press('Enter');
  await expect(error).toHaveCount(0);
  await expect(nextAmount).toBeFocused();
  await expect(nextAmount).toHaveValue('125,00');
  expect(monthlyReads).toHaveLength(readsBeforeChange);
  await nextAmount.fill('130,25');
  try {
    await month.fill('2026-11');
    await discard.press('Enter');
    await expect(month).toHaveValue('2026-11');
    await expect(month).toBeFocused();
    await expect(nextAmount).toHaveCount(0);
    await expect(current).toHaveCount(0);
    await expect.poll(() => monthlyReads.filter((path) => path.endsWith('/2026-11')).length).toBe(1);
  } finally { releaseMonth(); }
  await expect(current).toBeEnabled();
  await expect(month).toBeFocused();
  await expect(nextAmount).toHaveCount(0);
  expect(writes).toEqual([]);
});
