import { expect, test, type Locator, type Page } from '@playwright/test';

const budgetRoute = /^\/api\/v1\/budgets\/\d{4}-\d{2}$/u;
const category = {
  categoryId: 'active-expense', categoryName: 'Gasto sintético', groupId: 'active-group', groupName: 'Gastos actuales',
  isIncome: false, hidden: false, budgetedMinor: 8_000, spentMinor: 10_000, availableMinor: 3_000,
  percentUsed: 125, netSpentMinor: 10_000, netPercentUsed: 125, carryover: true, state: 'budgeted',
};
const baseTotals = {
  totalBudgetedMinor: -8_000, totalSpentMinor: 10_000, totalBalanceMinor: -2_000,
  totalIncomeMinor: 220_000, incomeAvailableMinor: 220_000, toBudgetMinor: 12_345,
};
const envelope = { budgetMode: 'envelope', assignedMinor: 8_000, netSpentMinor: 10_000 };
const tracking = { ...envelope, budgetMode: 'tracking' };

async function setup(page: Page, presentation: unknown, totalsPatch: Record<string, unknown> = {}) {
  const reads: string[] = [];
  const writes: string[] = [];
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.fallback() : route.abort());
  await page.route(url => budgetRoute.test(url.pathname), route => {
    const url = new URL(route.request().url());
    reads.push(url.search);
    return route.fulfill({ json: { data: {
      month: url.pathname.split('/').at(-1), currency: 'EUR', totals: { ...baseTotals, ...totalsPatch },
      ...(presentation === undefined ? {} : { presentation }), categories: [category], notes: [],
    } } });
  });
  page.on('request', request => { if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.method()); });
  await page.goto('/budgets?month=2026-10');
  const summary = page.locator('.budget-month-summary');
  await expect(summary.getByRole('heading', { name: 'Balance del mes' })).toBeVisible();
  return { summary, reads, writes };
}
function metric(summary: Locator, name: string) {
  return summary.getByText(name, { exact: true }).locator('..');
}
const amount = (summary: Locator, name: string) => metric(summary, name).locator('dd').first();

for (const [width, theme, mode] of [[320, 'dark', 'envelope'], [320, 'light', 'tracking'], [768, 'dark', 'tracking'], [768, 'light', 'envelope'], [1280, 'dark', 'envelope'], [1280, 'light', 'tracking']] as const) {
  test('monthly balance and normalized spending are exact without sign guesses: ' + width + ' ' + theme + ' ' + mode, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const { summary, reads, writes } = await setup(page, mode === 'envelope' ? envelope : tracking, { totalBudgetedMinor: mode === 'envelope' ? -8_000 : 8_000 });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(summary.locator('dl > div').first()).toContainText('Por asignar');
    await expect(amount(summary, 'Por asignar')).toHaveText(/123,45\s*€/u);
    await expect(amount(summary, 'Saldo del presupuesto')).toHaveText(/[-−]20,00\s*€/u);
    await expect(amount(summary, 'Saldo del presupuesto')).toHaveClass(/budget-negative/u);
    await expect(amount(summary, 'Asignado')).toHaveText(/80,00\s*€/u);
    await expect(amount(summary, 'Gasto neto')).toHaveText(/100,00\s*€/u);
    await expect(summary.getByText('Consumo de la asignación del mes')).toBeVisible();
    await expect(summary.locator('.budget-month-consumption')).toContainText('125 %');
    await expect(summary.locator('progress')).toHaveAttribute('aria-hidden', 'true');
    await expect(summary.getByRole('progressbar')).toHaveCount(0);
    await expect(summary.getByText(/Puede incluir importes de meses anteriores; no es el saldo de tus cuentas/u)).toBeVisible();
    await expect(summary.getByText(/Gasto por encima de lo asignado|Asignado menos gastado/u)).toHaveCount(0);
    await expect(summary.getByText(/[-−]180,00/u)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Editar asignación de ' + category.categoryName })).toBeVisible();
    if (width === 320) {
      const lead = await metric(summary, 'Por asignar').boundingBox();
      const balance = await metric(summary, 'Saldo del presupuesto').boundingBox();
      const assigned = await metric(summary, 'Asignado').boundingBox();
      const spent = await metric(summary, 'Gasto neto').boundingBox();
      expect(balance!.width).toBeGreaterThanOrEqual(lead!.width - 1);
      expect(Math.abs(assigned!.y - spent!.y)).toBeLessThanOrEqual(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(reads).toEqual(['?includeHidden=true']); expect(writes).toEqual([]);
  });
}

test('positive engine carryover can coexist with 125 percent of this month’s allocation consumed', async ({ page }) => {
  const { summary } = await setup(page, envelope, { totalBalanceMinor: 3_000 });
  await expect(amount(summary, 'Saldo del presupuesto')).toHaveText(/30,00\s*€/u);
  await expect(amount(summary, 'Saldo del presupuesto')).not.toHaveClass(/budget-negative/u);
  await expect(summary.locator('.budget-month-consumption')).toContainText('125 %');
});

test('net refunds remain negative spending instead of being recast as positive expense', async ({ page }) => {
  const { summary } = await setup(page, { ...envelope, netSpentMinor: -2_500 }, { totalSpentMinor: 2_500, totalBalanceMinor: 10_500 });
  await expect(amount(summary, 'Gasto neto')).toHaveText(/[-−]25,00\s*€/u);
  await expect(summary.getByText(/Reembolsos superiores al gasto/u)).toBeVisible();
  await expect(amount(summary, 'Saldo del presupuesto')).toHaveText(/105,00\s*€/u);
  await expect(summary.locator('.budget-month-consumption')).toHaveCount(0);
});

for (const [label, raw, assigned] of [['negative assignment', 8_000, -8_000], ['zero assignment', 0, 0]] as const) {
  test(label + ' retains its sign or zero with no ratio', async ({ page }) => {
    const { summary } = await setup(page, { ...envelope, assignedMinor: assigned, netSpentMinor: 0 }, { totalBudgetedMinor: raw, totalSpentMinor: 0, totalBalanceMinor: 0 });
    await expect(amount(summary, 'Asignado')).toHaveText(assigned === 0 ? /^0,00\s*€$/u : /^[-−]80,00\s*€$/u);
    await expect(amount(summary, 'Gasto neto')).toHaveText(/^0,00\s*€$/u);
    await expect(amount(summary, 'Saldo del presupuesto')).toHaveText(/^0,00\s*€$/u);
    await expect(summary.locator('.budget-month-consumption')).toHaveCount(0);
  });
}

test('a known assignment and spend never replace an unknown engine balance', async ({ page }) => {
  const { summary } = await setup(page, { ...tracking, netSpentMinor: 4_000 }, { totalBudgetedMinor: 8_000, totalSpentMinor: 4_000, totalBalanceMinor: null });
  await expect(amount(summary, 'Saldo del presupuesto')).toHaveText('Desconocido');
  await expect(amount(summary, 'Asignado')).toHaveText(/80,00\s*€/u);
  await expect(amount(summary, 'Gasto neto')).toHaveText(/40,00\s*€/u);
  await expect(summary.getByRole('progressbar', { name: 'Consumo de la asignación del mes: 50 %' })).toHaveAttribute('value', '50');
});

for (const [label, presentation, expectedNet] of [
  ['legacy absent', undefined, 'Desconocido'],
  ['mode unknown', { budgetMode: 'unknown', assignedMinor: 8_000, netSpentMinor: 10_000 }, /100,00\s*€/u],
  ['mode malformed', { budgetMode: 'other', assignedMinor: 8_000, netSpentMinor: 10_000 }, 'Desconocido'],
  ['amounts malformed', { budgetMode: 'envelope', assignedMinor: '8000', netSpentMinor: Number.MAX_SAFE_INTEGER + 1 }, 'Desconocido'],
] as const) {
  test(label + ' abstains without treating legacy/raw values as normalized', async ({ page }) => {
    const { summary } = await setup(page, presentation);
    await expect(amount(summary, 'Saldo del presupuesto')).toHaveText(/[-−]20,00\s*€/u);
    await expect(amount(summary, 'Asignado')).toHaveText('Desconocido');
    await expect(amount(summary, 'Gasto neto')).toHaveText(expectedNet);
    await expect(summary.locator('.budget-month-consumption')).toHaveCount(0);
  });
}

test('unsafe or malformed engine stock is unavailable, not zero or a derived balance', async ({ page }) => {
  const { summary } = await setup(page, envelope, { totalBalanceMinor: Number.MAX_SAFE_INTEGER + 1, toBudgetMinor: '12345' });
  await expect(amount(summary, 'Saldo del presupuesto')).toHaveText('Desconocido');
  await expect(amount(summary, 'Por asignar')).toHaveText('Desconocido');
  await expect(amount(summary, 'Asignado')).toHaveText(/80,00\s*€/u);
});
