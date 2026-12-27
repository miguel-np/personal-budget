import { expect, test, type Page } from '@playwright/test';

const activeMonth = '2026-10';
const monthly = /^\/api\/v1\/budgets\/\d{4}-\d{2}$/u;
type Row = {
  categoryId: string; categoryName: string; groupId: string; groupName: string; isIncome: boolean; isExpenseConfirmed?: boolean;
  hidden: boolean; budgetedMinor: number | null; spentMinor: number | null; availableMinor: number | null;
  percentUsed: number | null; netSpentMinor?: number | null; netPercentUsed?: number | null;
  carryover: boolean; state: 'budgeted' | 'zero' | 'unbudgeted' | 'unknown';
};
const refund: Row = {
  categoryId: 'refund-category', categoryName: 'Reembolso sintético', groupId: 'group', groupName: 'Gastos actuales',
  isIncome: false, isExpenseConfirmed: true, hidden: false, budgetedMinor: 8_000, spentMinor: 10_000, availableMinor: 18_000,
  percentUsed: 125, netSpentMinor: -10_000, netPercentUsed: null, carryover: false, state: 'budgeted',
};
const negativeRefund: Row = { ...refund, categoryId: 'negative-refund', categoryName: 'Reembolso con saldo negativo', availableMinor: -2_000, carryover: true };
const genuine: Row = {
  ...refund, categoryId: 'genuine', categoryName: 'Gasto con arrastre', netSpentMinor: 10_000, netPercentUsed: 125, availableMinor: 3_000, carryover: true,
};
const zero: Row = { ...refund, categoryId: 'zero', categoryName: 'Gasto cero', spentMinor: 0, percentUsed: 0, netSpentMinor: 0, netPercentUsed: 0, availableMinor: 8_000 };
const zeroAssignment: Row = { ...genuine, categoryId: 'zero-assignment', categoryName: 'Asignación cero', budgetedMinor: 0, state: 'zero', availableMinor: -10_000, percentUsed: null, netPercentUsed: null };
const unknown: Row = { ...refund, categoryId: 'unknown', categoryName: 'Gasto no comprobado', netSpentMinor: null, netPercentUsed: null };
const legacy: Row = { ...refund, categoryId: 'legacy', categoryName: 'Respuesta anterior' };
delete legacy.netSpentMinor;
delete legacy.netPercentUsed;
const mismatch: Row = { ...refund, categoryId: 'mismatch', categoryName: 'Porcentaje incoherente', netSpentMinor: 1_000, netPercentUsed: 125 };
const hidden: Row = { ...refund, categoryId: 'hidden-refund', categoryName: 'Reembolso histórico', groupId: 'hidden-group', groupName: 'Grupo oculto', hidden: true };
const income: Row = { ...refund, categoryId: 'income', categoryName: 'Ingreso sintético', isIncome: true, isExpenseConfirmed: false, netSpentMinor: null, netPercentUsed: null };
type Metric = 'percent_used' | 'remaining_minor' | 'overspend_minor' | 'overspend_percent';
const rule = (row: Row, metric: Metric, threshold: number, enabled = true) => ({ id: 'rule-' + row.categoryId + '-' + metric, categoryId: row.categoryId, metric, threshold, enabled });
type Rule = ReturnType<typeof rule>;
const event = (row: Row, r: Rule, observedValue: number) => ({
  eventId: 'event-' + r.id, ruleId: r.id, categoryId: row.categoryId, categoryName: row.categoryName, metric: r.metric,
  threshold: r.threshold, observedValue, month: activeMonth, message: 'Aviso sintético ' + r.id, status: 'active', currency: 'EUR',
});
type Event = ReturnType<typeof event>;

async function prepare(page: Page, rows: Row[], options: { dashboard?: boolean; rules?: Rule[]; events?: Event[]; evaluated?: Row[] } = {}) {
  const reads: string[] = [];
  const writes: string[] = [];
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.fallback() : route.abort());
  await page.route(url => monthly.test(url.pathname), route => {
    const url = new URL(route.request().url()); reads.push(url.pathname + url.search);
    const supplied = url.searchParams.get('includeHidden') === 'true' ? rows : rows.filter(row => !row.hidden);
    return route.fulfill({ json: { data: {
      month: url.pathname.split('/').at(-1), currency: 'EUR', totals: { totalBudgetedMinor: -8_000, totalSpentMinor: 10_000, totalBalanceMinor: 3_000, totalIncomeMinor: 20_000, incomeAvailableMinor: 20_000, toBudgetMinor: 12_345 },
      presentation: { budgetMode: 'envelope', assignedMinor: 8_000, netSpentMinor: 10_000 }, categories: supplied, notes: [],
    } } });
  });
  await page.route('**/api/v1/budget-alerts**', route => {
    const req = route.request();
    reads.push(new URL(req.url()).pathname + new URL(req.url()).search);
    const categories = (options.evaluated ?? rows).filter(row => !row.isIncome);
    return route.fulfill({ json: { data: {
      month: new URL(req.url()).searchParams.get('month'), currency: 'EUR', evaluatedAt: '2026-10-01T10:00:00Z',
      rules: options.rules ?? [], alerts: options.events ?? [], categories, warnings: [],
    } } });
  });
  page.on('request', request => { if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.method()); });
  await page.goto(options.dashboard ? '/' : '/budgets?month=' + activeMonth);
  return { reads, writes };
}

for (const width of [320, 768, 1280]) for (const theme of ['light', 'dark'] as const) {
  test('signed category net spending, zeros, unavailable ratios and read-only historical categories: ' + width + ' ' + theme, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const { reads, writes } = await prepare(page, [refund, genuine, zero, zeroAssignment, unknown, legacy, mismatch, hidden, income]);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const ledger = page.getByRole('region', { name: /Presupuestos por categoría;/u });
    await expect(ledger.getByRole('columnheader', { name: 'Gasto neto' })).toBeVisible();
    const row = (item: Row) => ledger.getByRole('row', { name: new RegExp(item.categoryName) });
    await expect(row(refund).getByRole('cell').nth(2)).toContainText(/[-−]100,00\s*€/u);
    await expect(row(refund).getByRole('cell').nth(3)).toHaveText('No aplicable');
    await expect(row(refund).getByText('Reembolsos superiores al gasto.', { exact: true })).toBeVisible();
    await expect(row(genuine).getByRole('cell').nth(2)).toContainText(/100,00\s*€/u);
    await expect(row(genuine).getByRole('cell').nth(3)).toHaveText('125 %');
    await expect(row(zero).getByRole('cell').nth(2)).toContainText(/0,00\s*€/u);
    await expect(row(zero).getByRole('cell').nth(3)).toHaveText('0 %');
    await expect(row(zeroAssignment).getByRole('cell').nth(3)).toHaveText('No aplicable');
    for (const unverified of [unknown, legacy]) {
      await expect(row(unverified).getByRole('cell').nth(2)).toHaveText('Desconocido');
      await expect(row(unverified).getByRole('cell').nth(3)).toHaveText('Desconocido');
    }
    await expect(row(mismatch).getByRole('cell').nth(2)).toContainText(/10,00\s*€/u);
    await expect(row(mismatch).getByRole('cell').nth(3)).toHaveText('Desconocido');
    await expect(ledger.getByRole('row', { name: /Reembolso histórico/u })).toHaveCount(0);
    const historicalSummary = page.getByText('Categorías históricas (1)', { exact: true });
    await historicalSummary.press('Enter');
    const history = page.getByRole('region', { name: /Presupuestos de categorías históricas/u });
    const historicalRefund = history.getByRole('row', { name: /Reembolso histórico/u });
    await expect(historicalRefund.getByRole('cell').nth(2)).toContainText(/[-−]100,00\s*€/u);
    await expect(historicalRefund.getByRole('cell').nth(3)).toHaveText('No aplicable');
    await expect(historicalRefund.getByRole('button')).toHaveCount(0);
    await expect(ledger.getByText(income.categoryName, { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect([...reads].sort()).toEqual(['/api/v1/budget-alerts?month=2026-10', '/api/v1/budgets/2026-10?includeHidden=true']);
    expect(writes).toEqual([]);
  });
}

test('a refund with positive category balance does not trigger a default spending alert', async ({ page }) => {
  const { writes } = await prepare(page, [refund], { dashboard: true });
  const panel = page.getByRole('article', { name: 'Límites que requieren atención' });
  await expect(panel.getByRole('heading', { name: 'Sin alertas de límite' })).toBeVisible();
  await expect(panel.getByText(refund.categoryName, { exact: true })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('default warnings keep an authentic negative balance independent from refund spending and rank it before real consumption', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const { writes } = await prepare(page, [negativeRefund, genuine, refund], { dashboard: true });
  const panel = page.getByRole('article', { name: 'Límites que requieren atención' });
  const alerts = panel.locator('.signal-alert');
  await expect(alerts).toHaveCount(2);
  const negative = alerts.first();
  await expect(negative).toContainText(negativeRefund.categoryName);
  await expect(negative).toContainText('Saldo de categoría negativo');
  await expect(negative).toContainText(/[-−]20,00\s*€/u);
  await expect(negative).not.toContainText(/% usado|Exceso registrado|Presupuesto superado/u);
  await expect(alerts.nth(1)).toContainText(genuine.categoryName);
  await expect(alerts.nth(1)).toContainText('125 %');
  await expect(panel.getByText(refund.categoryName, { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(writes).toEqual([]);
});

test('missing signed metadata cannot claim spending or an all-clear, but a known negative balance is independent', async ({ page }) => {
  await prepare(page, [legacy, unknown, mismatch], { dashboard: true });
  const panel = page.getByRole('article', { name: 'Límites que requieren atención' });
  await expect(panel.getByRole('heading', { name: 'Datos insuficientes para evaluar límites' })).toBeVisible();
  await expect(panel.locator('.signal-alert')).toHaveCount(0);
  await prepare(page, [{ ...legacy, availableMinor: -500 }], { dashboard: true });
  const alert = panel.locator('.signal-alert');
  await expect(alert).toContainText('Saldo de categoría negativo');
  await expect(alert).toContainText(/[-−]5,00\s*€/u);
  await expect(alert).not.toContainText(/% usado|100,00|Exceso registrado/u);
});

test('an unconfirmed expense classification cannot trigger a negative balance warning', async ({ page }) => {
  const contradictory: Row = { ...legacy, categoryId: 'kind-conflict', categoryName: 'Tipo contradictorio', isExpenseConfirmed: false, availableMinor: -500 };
  const unknownKind: Row = { ...legacy, categoryId: 'kind-unconfirmed', categoryName: 'Tipo desconocido', availableMinor: -800 };
  delete unknownKind.isExpenseConfirmed;
  const { writes } = await prepare(page, [contradictory, unknownKind], { dashboard: true });
  const panel = page.getByRole('article', { name: 'Límites que requieren atención' });
  await expect(panel.getByRole('heading', { name: 'Datos insuficientes para evaluar límites' })).toBeVisible();
  await expect(panel.locator('.signal-alert')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('configured current events require genuine signed evidence and preserve a real remaining-amount rule for refunds', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 }); await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const falseRefund = rule(refund, 'percent_used', 80);
  const trueRemaining = rule(refund, 'remaining_minor', 18_000);
  const trueUsage = rule(genuine, 'percent_used', 80);
  const oldUsage = rule(legacy, 'percent_used', 80);
  const incoherentUsage = rule(mismatch, 'percent_used', 80);
  const hiddenUsage = rule(hidden, 'percent_used', 80);
  const rules = [falseRefund, trueRemaining, trueUsage, oldUsage, incoherentUsage, hiddenUsage];
  const events = [event(refund, falseRefund, 125), event(refund, trueRemaining, 18_000), event(genuine, trueUsage, 125), event(legacy, oldUsage, 125), event(mismatch, incoherentUsage, 125), event(hidden, hiddenUsage, 125)];
  const { writes } = await prepare(page, [refund, genuine, legacy, mismatch, hidden], { rules, events });
  const panel = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Alertas presupuestarias locales' }) });
  await expect(panel.getByRole('heading', { name: 'Reglas configuradas (6)' })).toBeVisible();
  await expect(panel.getByText('No se evalúa mientras la categoría o su grupo estén ocultos.')).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Avisos del periodo (2)' })).toBeVisible();
  await expect(panel.getByText(/Hay avisos que no se han podido comprobar/u)).toBeVisible();
  const remaining = panel.locator('.comparison-row').filter({ hasText: 'Aviso sintético ' + trueRemaining.id });
  await expect(remaining).toContainText(/Gasto neto: [-−]100,00/u);
  await expect(remaining).toContainText(/Disponible: 180,00/u);
  const detail = remaining.getByRole('link', { name: 'Ver detalle en Presupuestos' });
  expect((await detail.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await expect(panel.getByText(/Importe restante de la asignación del mes/u).first()).toBeVisible();
  const early = page.getByRole('region', { name: 'Avisos tempranos' });
  await expect(early.getByRole('listitem')).toHaveCount(1);
  await expect(early).toContainText(genuine.categoryName);
  for (const invalid of [falseRefund, oldUsage, incoherentUsage, hiddenUsage]) {
    await expect(panel.getByText('Aviso sintético ' + invalid.id, { exact: true })).toHaveCount(0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(writes).toEqual([]);
});

test('a percentage warning whose signed snapshot changed cannot appear as an early warning', async ({ page }) => {
  const r = rule(genuine, 'percent_used', 80);
  const { writes } = await prepare(page, [{ ...genuine, netSpentMinor: -10_000, netPercentUsed: null }], { rules: [r], events: [event(genuine, r, 125)], evaluated: [genuine] });
  await expect(page.getByRole('heading', { name: 'Avisos del periodo (1)' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Avisos tempranos' })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('fractional net evidence matches the backend quotient-and-remainder display and exact threshold rounding', async ({ page }) => {
  const fractional: Row = { ...genuine, categoryId: 'fractional', categoryName: 'Consumo fraccionario', budgetedMinor: 131,
    spentMinor: 161, percentUsed: 122.90076335877863, netSpentMinor: 161, netPercentUsed: 122.90076335877862, availableMinor: 20 };
  const r = rule(fractional, 'percent_used', 123);
  const { writes } = await prepare(page, [fractional], { rules: [r], events: [event(fractional, r, 123)] });
  const ledger = page.getByRole('region', { name: /Presupuestos por categoría;/u });
  await expect(ledger.getByRole('row', { name: /Consumo fraccionario/u }).getByRole('cell').nth(3)).toHaveText('122,9 %');
  await expect(page.getByRole('heading', { name: 'Avisos del periodo (1)' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Avisos tempranos' })).toContainText('Consumido: 123 %');
  expect(writes).toEqual([]);
  const dashboard = await prepare(page, [fractional], { dashboard: true });
  const panel = page.getByRole('article', { name: 'Límites que requieren atención' });
  await expect(panel.locator('.signal-alert')).toContainText('122,9 % usado');
  expect(dashboard.writes).toEqual([]);
});

test('a known spend with no positive assignment never claims that default limits were evaluated', async ({ page }) => {
  const absent: Row = { ...genuine, categoryId: 'absent-assignment', categoryName: 'Sin asignación explícita', budgetedMinor: 0,
    state: 'unbudgeted', availableMinor: 3_000, percentUsed: null, netPercentUsed: null };
  const noBudget: Row = { ...absent, categoryId: 'zero-budget', categoryName: 'Asignación cero', state: 'zero' };
  const withdrawal: Row = { ...absent, categoryId: 'negative-assignment', categoryName: 'Retirada de asignación', state: 'budgeted', budgetedMinor: -200 };
  const { writes } = await prepare(page, [absent, noBudget, withdrawal], { dashboard: true });
  const panel = page.getByRole('article', { name: 'Límites que requieren atención' });
  await expect(panel.getByRole('heading', { name: 'Datos insuficientes para evaluar límites' })).toBeVisible();
  await expect(panel.getByText(/Faltan asignaciones positivas/u)).toBeVisible();
  await expect(panel.locator('.signal-alert')).toHaveCount(0);
  expect(writes).toEqual([]);
});
