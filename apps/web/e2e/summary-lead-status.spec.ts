import { expect, test, type Page } from '@playwright/test';

test.use({ timezoneId: 'America/New_York' });
test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

const baseSummary = {
  incomeMinor: 50000, expenseMinor: 20000, savingsMinor: 30000, savingsRatePercent: 60 as number | null,
  transactionCount: 4, unconvertedTransactionCount: 0, unclassifiedInflowMinor: 0,
};

const unclassifiedWarning = 'Hay entradas positivas sin categoría; no se contabilizan como ingresos hasta clasificarlas.';

async function showSummary(page: Page, start: string, end: string, amounts: Partial<typeof baseSummary>) {
  const reads: string[] = [];
  const actions: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && request.method() !== 'GET') actions.push(path);
  });
  await page.route(/\/api\/v1\/reports\/summary\?/, async route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('startDate') !== start || query.get('endDate') !== end) return route.continue();
    expect(route.request().headers()['x-budget-utc-offset']).toBe('-300');
    reads.push(route.request().method());
    const response = await route.fetch();
    const payload = await response.json();
    const warnings = amounts.unclassifiedInflowMinor ? [...payload.data.warnings, unclassifiedWarning] : payload.data.warnings;
    await route.fulfill({ response, json: { data: { ...payload.data, ...baseSummary, ...amounts, warnings } } });
  });
  // December 31 at 23:30 locally; January 1 has already started in UTC.
  await page.clock.setFixedTime(new Date('2027-01-01T04:30:00Z'));
  await page.goto('/?startDate=' + start + '&endDate=' + end);
  return { lead: page.getByRole('article', { name: 'Balance del periodo', exact: true }), reads, actions };
}

test('names recorded savings and a period containing the local civil date', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 850 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const { lead, reads, actions } = await showSummary(page, '2026-12-01', '2026-12-31', {});
  await expect(lead.locator('.summary-lead-outcome')).toHaveText(/Ahorro neto registrado: 300,00\s*€/u);
  await expect(lead.locator('.summary-outcome-positive')).toHaveText(/300,00\s*€/u);
  await expect(lead.locator('.summary-lead-period')).toContainText('Periodo en curso');
  await expect(lead.locator('.summary-lead-period')).toContainText(/Tasa de ahorro: 60\s*%/u);
  await expect(lead.locator('.summary-lead-allocation')).toBeVisible();
  expect(await lead.getByRole('link', { name: /Cambiar cuentas incluidas/u }).evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every(method => method === 'GET')).toBe(true);
  expect(actions).toEqual([]);
});

test('labels partial amounts before showing a negative difference and its unchanged rate', async ({ page }) => {
  await page.setViewportSize({ width: 1340, height: 900 });
  const { lead, reads, actions } = await showSummary(page, '2026-11-01', '2026-11-30', {
    expenseMinor: 65000, savingsMinor: -15000, savingsRatePercent: -30, unconvertedTransactionCount: 1,
  });
  await expect(lead.locator('.summary-lead-coverage + .summary-lead-outcome')).toHaveText(/Diferencia registrada: [-−]150,00\s*€/u);
  await expect(lead.locator('.summary-outcome-negative')).toHaveText(/[-−]150,00\s*€/u);
  await page.setViewportSize({ width: 320, height: 640 });
  const coverage = lead.getByRole('link', { name: 'Ver cobertura · 1 movimiento sin conversión' });
  await coverage.press('Enter');
  await expect(page.getByRole('heading', { name: 'Cobertura de los importes' })).toBeFocused();
  await expect(lead.locator('.summary-lead-coverage')).toHaveText('Importes parciales: no incluyen movimientos sin convertir.');
  await expect(lead.locator('.summary-lead-period')).toContainText(/Tasa de ahorro sobre importes incluidos: [-−]30\s*%/u);
  await expect(lead).not.toContainText('Periodo en curso');
  await expect(lead.locator('.summary-lead-allocation')).toHaveCount(0);
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every(method => method === 'GET')).toBe(true);
  expect(actions).toEqual([]);
});

test('keeps an observed zero without counting unclassified income or labeling the future ongoing', async ({ page }) => {
  const { lead } = await showSummary(page, '2027-01-01', '2027-01-31', {
    expenseMinor: 50000, savingsMinor: 0, savingsRatePercent: 0, unclassifiedInflowMinor: 15000,
  });
  await expect(lead.locator('.summary-lead-outcome')).toHaveText('Ingresos y gastos incluidos coinciden');
  await expect(page.getByText(unclassifiedWarning, { exact: true })).toBeVisible();
  await expect(lead.locator('.summary-lead-period')).toContainText(/Tasa de ahorro: 0\s*%/u);
  await expect(lead.locator('dd').last()).toHaveText(/0,00\s*€/u);
  await expect(lead).not.toContainText('Periodo en curso');
});

test('continues to show no amounts or rate when no movements could be converted', async ({ page }) => {
  const { lead } = await showSummary(page, '2026-12-01', '2026-12-31', {
    incomeMinor: 0, expenseMinor: 0, savingsMinor: 0, savingsRatePercent: null,
    transactionCount: 2, unconvertedTransactionCount: 2,
  });
  await expect(lead.locator('.summary-lead-outcome')).toHaveText('Sin movimientos consolidados');
  await expect(lead.locator('dd')).toHaveText(['Sin datos', 'Sin datos', 'Sin datos']);
  await expect(lead).not.toContainText('Tasa de ahorro');
  await expect(lead).not.toContainText('Importes parciales');
});
