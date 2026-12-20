import { expect, test } from '@playwright/test';

const accountScope = { label: 'Cuentas sintéticas elegidas', accountIds: ['synthetic'] };
const observation = { categoryId: 'flex', expenseMinor: 120000, transactionCount: 12 };
const baseline = {
  currency: 'EUR', startDate: '2026-09-01', endDate: '2027-02-28', periodMonths: 6,
  transactionCount: 18, unconvertedTransactionCount: 0, monthlyIncomeMinor: 100000,
  monthlyExpenseMinor: 60000, monthlySavingsMinor: 40000, observations: [observation],
};
const proposal = (id: string, categoryName: string) => ({
  id, categoryId: id, categoryName, suggestedReductionPercent: 10, observedMonthlyExpenseMinor: 20000,
  confidence: 'high', explanation: 'Aumento frente a la media anterior.', evidence: { transactionCount: 12, periodMonths: 6, observedExpenseMinor: 120000 }, warnings: [],
});
const diagnosis = {
  accountScope, baseline,
  proposals: [proposal('flex', 'Ocio'), proposal('essential', 'Vivienda'), proposal('protected', 'Salud'), proposal('unclassified', 'Sin clasificar')],
  categoryChoices: [
    { categoryId: 'flex', classification: 'flexible' }, { categoryId: 'essential', classification: 'essential' },
    { categoryId: 'protected', classification: 'protected' }, { categoryId: 'unclassified', classification: 'unclassified' },
  ],
};

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('reuses local diagnosis and only simulates the explicitly selected flexible category', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const calls: string[] = [];
  await page.route('**/api/v1/budget-improvements**', async (route) => {
    const req = route.request();
    calls.push(req.method() + ' ' + new URL(req.url()).pathname);
    if (req.method() === 'GET') return route.fulfill({ json: { data: diagnosis } });
    expect(req.postDataJSON()).toEqual({ periodMonths: 6, reductions: [{ categoryId: 'flex', reductionPercent: 15 }] });
    return route.fulfill({ json: { data: {
      accountScope: { ...accountScope, label: 'Cuentas de la base simulada' }, baseline, comparison: { baselineMonthlySavingsMinor: 40000, scenarioMonthlySavingsMinor: 43000, improvementMonthlyMinor: 3000 },
      simulation: { warnings: [], selectedCategories: [{ categoryId: 'flex', categoryName: 'Ocio', reductionPercent: 15 }] },
    } } });
  });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar margen del presupuesto' });
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
  await page.getByText('Planificar mi dinero', { exact: true }).press('Enter');
  await page.getByRole('link', { name: 'Revisar presupuesto', exact: true }).press('Enter');
  await expect(panel.getByRole('heading', { name: 'Revisar margen del presupuesto' })).toBeFocused();
  expect(calls).toHaveLength(0);
  await panel.getByRole('button', { name: 'Buscar ajustes posibles' }).press('Enter');
  await expect(panel).toContainText('Cuentas sintéticas elegidas · EUR');
  const options = panel.getByLabel('Categoría a revisar');
  await expect(options.getByRole('option')).toHaveText(['Elige una propuesta', 'Ocio']);
  await expect(options).toHaveValue('');
  await options.selectOption('flex');
  await expect(panel).toContainText('Aumento frente a la media anterior.');
  expect(calls).toHaveLength(1);
  const percent = panel.getByLabel('Reducción hipotética (%)');
  await expect(percent).toHaveValue('10');
  await percent.fill('101');
  await expect(panel.getByRole('button', { name: 'Simular ajuste' })).toBeDisabled();
  await percent.fill('15');
  const simulate = panel.getByRole('button', { name: 'Simular ajuste' });
  await simulate.press('Enter');
  const result = panel.getByRole('region', { name: 'Ahorro neto mensual antes y después' });
  await expect(result).toBeVisible();
  await expect(simulate).toBeFocused();
  await expect(result).toContainText('Hipótesis solicitada: reducir un 15 % el gasto en Ocio');
  await expect(result).not.toContainText('10 %');
  await expect(result).toContainText('Cuentas de la base simulada');
  await expect(result.locator('time[datetime="2026-09-01"]')).toBeVisible();
  await expect(result.locator('time[datetime="2027-02-28"]')).toBeVisible();
  await expect(result).toContainText('430,00');
  await expect(result).toContainText('No reserva dinero ni modifica tu presupuesto.');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await percent.fill('20');
  await expect(result).toHaveCount(0);
  expect(calls).toEqual(['GET /api/v1/budget-improvements', 'POST /api/v1/budget-improvements/simulate']);
});

test('distinguishes no eligible proposals from missing conversions', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const writes: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/v1/') && req.method() !== 'GET') writes.push(req.url());
  });
  let missing = false;
  await page.route('**/api/v1/budget-improvements?*', (route) => route.fulfill({ json: {
    data: { ...diagnosis, proposals: [proposal('essential', 'Vivienda')], baseline: { ...baseline, unconvertedTransactionCount: missing ? 1 : 0 } },
  } }));
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar margen del presupuesto' });
  await panel.getByRole('button', { name: 'Buscar ajustes posibles' }).click();
  await expect(panel).toContainText('Sin ajustes respaldados por el historial');
  await expect(panel.getByRole('link', { name: 'Revisar divisas y conversiones' })).toHaveCount(0);
  missing = true;
  await panel.getByRole('button', { name: 'Volver a cargar diagnóstico' }).click();
  await expect(panel).toContainText('Faltan conversiones');
  await expect(panel.getByLabel('Categoría a revisar')).toHaveCount(0);
  const recovery = panel.getByRole('link', { name: 'Revisar divisas y conversiones' });
  await recovery.press('Enter');
  await expect(page).toHaveURL(/\/settings#settings-currency$/u);
  const heading = page.getByRole('heading', { name: 'Divisa de análisis y conversiones' });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(writes).toEqual([]);
  await page.goto('/settings');
  await expect(heading).not.toBeFocused();
});

test('rejects a stale scenario when global scope changes during calculation', async ({ page }) => {
  await page.route('**/api/v1/budget-improvements?*', (route) => route.fulfill({ json: { data: diagnosis } }));
  await page.route('**/api/v1/budget-improvements/simulate', (route) => route.fulfill({ json: {
    data: { accountScope: { ...accountScope, accountIds: ['changed'] }, baseline },
  } }));
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar margen del presupuesto' });
  await panel.getByRole('button', { name: 'Buscar ajustes posibles' }).click();
  await panel.getByLabel('Categoría a revisar').selectOption('flex');
  await panel.getByRole('button', { name: 'Simular ajuste' }).click();
  await expect(panel.getByRole('alert')).toContainText('ya no coinciden');
  await expect(panel.getByRole('heading', { name: 'Ahorro neto mensual antes y después' })).toHaveCount(0);
});

test('opens the movements behind the selected budget proposal by keyboard without writes', async ({ request, page }) => {
  const accountIds = ['synthetic-account-1'];
  const scope = await request.put('http://127.0.0.1:3000/api/v1/preferences/accounts', { data: { mode: 'selected', accountIds } });
  expect(scope.ok()).toBe(true);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/api/v1/budget-improvements?*', (route) => route.fulfill({ json: { data: {
    ...diagnosis, accountScope: { ...accountScope, accountIds },
    proposals: [{ ...proposal('my-proposal', 'Alimentación sintética'), categoryId: 'synthetic-food' }],
    categoryChoices: [{ categoryId: 'synthetic-food', classification: 'flexible' }],
  } } }));
  const writes: string[] = [];
  page.on('request', (req) => {
    if (new URL(req.url()).pathname.startsWith('/api/v1/') && req.method() !== 'GET') writes.push(req.url());
  });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar margen del presupuesto' });
  await panel.getByRole('button', { name: 'Buscar ajustes posibles' }).press('Enter');
  await panel.getByLabel('Categoría a revisar').selectOption('my-proposal');
  await expect(panel).toContainText('Gasto medio observado');
  const link = panel.getByRole('link', { name: 'Ver movimientos de la categoría' });
  await expect(link).toHaveAttribute('href', '/movements?startDate=2026-09-01&endDate=2027-02-28&categoryId=synthetic-food');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const recent = panel.getByText('Ver evidencia y límites', { exact: true });
  await link.focus();
  await expect(link).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(recent).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(link).toBeFocused();
  const movements = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/v1/transactions');
  await page.keyboard.press('Enter');
  const response = await movements;
  expect(response.ok()).toBe(true);
  const params = new URL(response.url()).searchParams;
  expect(params.get('startDate')).toBe('2026-09-01');
  expect(params.get('endDate')).toBe('2027-02-28');
  expect(params.get('categoryId')).toBe('synthetic-food');
  expect(params.has('accountId')).toBe(false);
  const { data } = await response.json() as { data: { account: string; category: string }[] };
  expect(data.length).toBeGreaterThan(0);
  expect(data.every((entry) => entry.account === 'synthetic-account-1' && entry.category === 'synthetic-food')).toBe(true);
  await expect(page.getByRole('heading', { name: 'Movimientos', level: 1 })).toBeFocused();
  expect(writes).toEqual([]);
});


test('requires a new diagnosis when category spending changed despite matching dates, scope and counts', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const calls: string[] = [];
  let checked = false;
  const newBaseline = { ...baseline, observations: [{ ...observation, expenseMinor: 180000 }] };
  await page.route('**/api/v1/budget-improvements**', async route => {
    const req = route.request();
    calls.push(req.method());
    if (req.method() === 'GET') {
      const current = checked ? {
        ...diagnosis, baseline: newBaseline, proposals: [{
          ...diagnosis.proposals[0], observedMonthlyExpenseMinor: 30000,
          evidence: { ...diagnosis.proposals[0]!.evidence, observedExpenseMinor: 180000 },
        }],
      } : diagnosis;
      return route.fulfill({ json: { data: current } });
    }
    const percent = req.postDataJSON().reductions[0].reductionPercent;
    expect(percent).toBe(30);
    await route.fulfill({ json: { data: {
      accountScope, baseline: newBaseline,
      comparison: { baselineMonthlySavingsMinor: 40000, scenarioMonthlySavingsMinor: 49000, improvementMonthlyMinor: 9000 },
      simulation: { warnings: [], selectedCategories: [{ categoryId: 'flex', categoryName: 'Ocio', reductionPercent: percent }] },
    } } });
  });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar margen del presupuesto' });
  await panel.getByRole('button', { name: 'Buscar ajustes posibles' }).press('Enter');
  const category = panel.getByLabel('Categoría a revisar');
  const percent = panel.getByLabel('Reducción hipotética (%)');
  const simulate = panel.getByRole('button', { name: 'Simular ajuste' });
  const result = panel.getByRole('region', { name: 'Ahorro neto mensual antes y después' });
  await category.selectOption('flex');
  await percent.fill('30');
  await simulate.press('Enter');
  await expect(panel.getByRole('alert')).toContainText('ya no coinciden con el diagnóstico');
  await expect(result).toHaveCount(0);
  await expect(simulate).toHaveCount(0);
  expect(calls).toEqual(['GET', 'POST']);
  checked = true;
  const reload = panel.getByRole('button', { name: 'Volver a cargar diagnóstico' });
  await expect(reload).toBeFocused();
  await page.keyboard.press('Enter');
  await category.selectOption('flex');
  await expect(panel.getByText(/^300,00\s*€ al mes$/u)).toBeVisible();
  await percent.fill('30');
  await simulate.press('Enter');
  await expect(result).toContainText('490,00');
  expect(calls).toEqual(['GET', 'POST', 'GET', 'POST']);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('compares one compatible savings goal without requesting or allocating anything else', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const calls: string[] = [];
  const goal = {
    goalId: 'reserve', goalName: 'Reserva sintética', targetDate: '2027-12-31', currency: 'EUR',
    estimatedMonthlySavingsAllocatedMinor: 2000, baselineProjectedBalanceMinor: 50000,
    scenarioProjectedBalanceMinor: 64000, warnings: ['El cálculo solo destina parte del ahorro.'],
  };
  await page.route('**/api/v1/budget-improvements**', async route => {
    const req = route.request();
    calls.push(req.method() + ' ' + new URL(req.url()).pathname);
    if (req.method() === 'GET') return route.fulfill({ json: { data: diagnosis } });
    return route.fulfill({ json: { data: {
      accountScope, baseline,
      comparison: { baselineMonthlySavingsMinor: 40000, scenarioMonthlySavingsMinor: 43000, improvementMonthlyMinor: 3000 },
      simulation: { warnings: [], selectedCategories: [{ categoryId: 'flex', categoryName: 'Ocio', reductionPercent: 10 }] },
      goalImpacts: [goal,
        { ...goal, goalId: 'travel', goalName: 'Viaje sintético', scenarioProjectedBalanceMinor: 70000, warnings: [] },
        { ...goal, goalId: 'other', goalName: 'Otra divisa', currency: 'USD' },
        { ...goal, goalId: 'invalid', goalName: 'Fecha no válida', targetDate: '2027-02-29' },
      ],
    } } });
  });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar margen del presupuesto' });
  await panel.getByRole('button', { name: 'Buscar ajustes posibles' }).press('Enter');
  await panel.getByLabel('Categoría a revisar').selectOption('flex');
  await panel.getByRole('button', { name: 'Simular ajuste' }).press('Enter');
  const result = panel.getByRole('region', { name: 'Ahorro neto mensual antes y después' });
  const disclosure = result.getByText('Ver el efecto en un objetivo de ahorro', { exact: true });
  await disclosure.press('Enter');
  const selector = result.getByLabel('Objetivo para comparar');
  await expect(selector).toHaveValue('');
  await expect(selector.getByRole('option')).toHaveText(['Elige un objetivo', 'Reserva sintética · 31 dic 2027', 'Viaje sintético · 31 dic 2027']);
  await expect(result.getByText('Con el plan actual')).toHaveCount(0);
  await selector.selectOption('reserve');
  await expect(result.getByText('Con el plan actual').locator('+ dd')).toHaveText(/500,00\s*€/u);
  await expect(result.getByText('Con el ajuste simulado').locator('+ dd')).toHaveText(/640,00\s*€/u);
  await expect(result).toContainText(/supone aportar 20,00\s*€ más al mes/u);
  await expect(result).toContainText('El cálculo solo destina parte del ahorro.');
  await selector.selectOption('travel');
  await expect(result.getByText('Con el ajuste simulado').locator('+ dd')).toHaveText(/700,00\s*€/u);
  await expect(result).not.toContainText('El cálculo solo destina parte del ahorro.');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await panel.getByLabel('Reducción hipotética (%)').fill('20');
  await expect(selector).toHaveCount(0);
  expect(calls).toEqual(['GET /api/v1/budget-improvements', 'POST /api/v1/budget-improvements/simulate']);
});
