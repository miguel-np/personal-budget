import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const activeMonth = '2026-10';
const nextMonth = '2026-11';

function category(categoryId: string, categoryName: string, percentUsed: number | null, availableMinor: number | null, carryover = false) {
  return {
    categoryId, categoryName, groupId: 'early-warning-group', groupName: 'Gastos previstos',
    isIncome: false, hidden: false, budgetedMinor: 10_000,
    spentMinor: percentUsed === null ? null : percentUsed * 100,
    netSpentMinor: percentUsed === null ? null : percentUsed * 100, netPercentUsed: percentUsed,
    availableMinor, percentUsed, carryover, state: 'budgeted',
  };
}

const food = category('synthetic-food', 'Alimentación sintética', 50, 5_000);
const transport = category('early-warning-transport', 'Transporte previsto', 70, 3_000);
const carryover = category('early-warning-carryover', 'Viajes con arrastre', 120, 4_000, true);
const highThreshold = category('early-warning-high', 'Umbral alto', 90, 1_000);
const disabled = category('early-warning-disabled', 'Regla desactivada', 90, 1_000);
const dismissed = category('early-warning-dismissed', 'Aviso silenciado', 90, 1_000);
const negative = category('early-warning-negative', 'Saldo negativo de ejemplo', 120, -2_000);
const unknown = category('early-warning-unknown', 'Importe desconocido', null, null);
const categories = [food, transport, carryover, highThreshold, disabled, dismissed, negative, unknown];

function rule(item: ReturnType<typeof category>, threshold: number, enabled = true) {
  return { id: 'rule-' + item.categoryId, categoryId: item.categoryId, metric: 'percent_used', threshold, enabled };
}

function alert(item: typeof transport, threshold: number) {
  return {
    eventId: 'event-' + item.categoryId, ruleId: 'rule-' + item.categoryId,
    categoryId: item.categoryId, categoryName: item.categoryName,
    metric: 'percent_used', threshold, observedValue: item.percentUsed,
    month: activeMonth, message: 'Consumo de la asignación por encima del umbral configurado.',
    status: 'active', currency: 'EUR',
  };
}

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('active configured percentage warnings appear before the category ledger without inventing a negative balance or another alert', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const monthlyReads: string[] = [];
  const alertReads: string[] = [];
  const writes: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
    if (/^\/api\/v1\/budgets\/\d{4}-\d{2}$/u.test(url.pathname)) monthlyReads.push(url.pathname);
    if (url.pathname === '/api/v1/budget-alerts') alertReads.push(url.search);
  });
  const { promise: waitForNextMonth, resolve: releaseNextMonth } = Promise.withResolvers<void>();
  await page.route(url => /^\/api\/v1\/budgets\/2026-(10|11)$/u.test(url.pathname), async (route) => {
    const month = new URL(route.request().url()).pathname.split('/').at(-1);
    if (month === nextMonth) await waitForNextMonth;
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.categories = month === activeMonth ? categories : [food];
    await route.fulfill({ response, json: payload });
  });
  await page.route('**/api/v1/budget-alerts?month=*', async (route) => {
    const month = new URL(route.request().url()).searchParams.get('month');
    const current = month === activeMonth;
    await route.fulfill({ json: { data: {
      month, evaluatedAt: '2026-12-24T10:00:00Z', currency: 'EUR',
      categories: current ? categories : [food],
      rules: current ? [rule(transport, 65), rule(carryover, 100), rule(highThreshold, 95), rule(disabled, 80, false), rule(dismissed, 80)] : [],
      alerts: current ? [alert(transport, 65), alert(carryover, 100)] : [],
      warnings: [],
    } } });
  });

  await page.goto('/budgets?month=' + activeMonth);
  await expect(page.getByRole('heading', { name: 'Avisos del periodo (2)' })).toBeVisible();
  const ledger = page.getByRole('heading', { name: 'Categorías de gasto' });
  await expect(ledger).toBeVisible();
  await expect(page.getByText('1 categoría en negativo', { exact: true })).toBeVisible();
  const notice = page.getByRole('region', { name: 'Avisos tempranos', exact: true });
  await expect(notice).toBeVisible();
  expect(await notice.evaluate((element) => Boolean(element.compareDocumentPosition(document.getElementById('budget-detail-heading')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await expect(notice.getByRole('listitem')).toHaveCount(2);
  const transportWarning = notice.getByRole('listitem').filter({ hasText: 'Transporte previsto' });
  await expect(transportWarning).toContainText('70 %');
  await expect(transportWarning).toContainText('65 %');
  const carryoverWarning = notice.getByRole('listitem').filter({ hasText: 'Viajes con arrastre' });
  await expect(carryoverWarning).toContainText('120 %');
  await expect(carryoverWarning).toContainText('100 %');
  await expect(carryoverWarning).not.toContainText(/saldo negativo|presupuesto superado/iu);
  for (const excluded of [highThreshold, disabled, dismissed, negative, unknown]) {
    await expect(notice.getByText(excluded.categoryName, { exact: true })).toHaveCount(0);
  }
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  const foodAction = page.getByRole('button', { name: 'Editar asignación de Alimentación sintética', exact: true });
  await foodAction.press('Enter');
  const draft = page.getByLabel('Nueva asignación para Alimentación sintética');
  await draft.fill('123,45');
  const search = page.getByRole('searchbox', { name: 'Buscar categorías' });
  await search.fill('Saldo negativo de ejemplo');
  const negativeOnly = page.getByLabel('Solo con saldo negativo');
  await negativeOnly.press('Space');
  await expect(negativeOnly).toBeChecked();
  const readsBeforeNavigation = [monthlyReads.length, alertReads.length];
  await transportWarning.getByRole('button', { name: 'Ver categoría Transporte previsto', exact: true }).press('Enter');
  await expect(search).toHaveValue('');
  await expect(negativeOnly).not.toBeChecked();
  await expect(page.getByRole('row', { name: /Transporte previsto/u })).toBeFocused();
  await expect(draft).toHaveValue('123,45');
  expect([monthlyReads.length, alertReads.length]).toEqual(readsBeforeNavigation);
  expect(writes).toEqual([]);

  await page.getByRole('form', { name: /Editar asignación de Alimentación/u }).getByRole('button', { name: 'Cancelar', exact: true }).press('Enter');
  try {
    await page.getByLabel('Mes del presupuesto').fill(nextMonth);
    await expect(notice).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Avisos del periodo (0)' })).toBeVisible();
  } finally { releaseNextMonth(); }
  await expect(foodAction).toBeEnabled();
  await expect(notice).toHaveCount(0);
  expect(writes).toEqual([]);
});

for (const mismatch of ['currency', 'observed'] as const) {
  test('a mismatched ' + mismatch + ' does not become an early warning', async ({ page }) => {
    const writes: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
    });
    await page.route(url => url.pathname === '/api/v1/budgets/' + activeMonth, async route => {
      const response = await route.fetch();
      const payload = await response.json();
      payload.data.categories = [transport];
      await route.fulfill({ response, json: payload });
    });
    const currency = mismatch === 'currency' ? 'GBP' : 'EUR';
    const warning = { ...alert(transport, 65), currency, observedValue: mismatch === 'observed' ? 99 : 70 };
    await page.route('**/api/v1/budget-alerts?month=*', route => route.fulfill({ json: { data: {
      month: activeMonth, evaluatedAt: '2026-12-24T10:00:00Z', currency, categories: [transport],
      rules: [rule(transport, 65)], alerts: [warning], warnings: [],
    } } }));
    await page.goto('/budgets?month=' + activeMonth);
    await expect(page.getByRole('heading', { name: 'Avisos del periodo (0)' })).toBeVisible();
    await expect(page.getByText(/Hay avisos que no se han podido comprobar/u)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Categorías de gasto' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Avisos tempranos' })).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}
