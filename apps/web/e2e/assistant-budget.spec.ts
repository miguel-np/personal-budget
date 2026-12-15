import { expect, test } from '@playwright/test';

const accountScope = { label: 'Cuentas sintéticas elegidas', accountIds: ['synthetic'] };
const baseline = { currency: 'EUR', startDate: '2026-09-01', endDate: '2027-02-28', transactionCount: 18, unconvertedTransactionCount: 0 };
const proposal = (id: string, categoryName: string) => ({
  id, categoryId: id, categoryName, suggestedReductionPercent: 10, observedMonthlyExpenseMinor: 20000,
  confidence: 'high', explanation: 'Aumento frente a la media anterior.', evidence: { transactionCount: 12, periodMonths: 6 }, warnings: [],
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
      accountScope, baseline, comparison: { baselineMonthlySavingsMinor: 40000, scenarioMonthlySavingsMinor: 42000, improvementMonthlyMinor: 2000 },
      simulation: { warnings: [] },
    } } });
  });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar margen del presupuesto' });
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
  await panel.getByRole('button', { name: 'Simular ajuste' }).click();
  await expect(panel.getByRole('heading', { name: 'Ahorro neto mensual antes y después' })).toBeVisible();
  await expect(panel).toContainText('420,00');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  expect(calls).toEqual(['GET /api/v1/budget-improvements', 'POST /api/v1/budget-improvements/simulate']);
  await options.selectOption('');
  await expect(panel.getByRole('heading', { name: 'Ahorro neto mensual antes y después' })).toHaveCount(0);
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
