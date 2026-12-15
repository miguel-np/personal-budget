import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const query = '**/api/v1/reports/summary?*';

test.beforeEach(async ({ request, page }) => {
  await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date('2027-03-12T12:00:00Z'));
});

async function stubSummaries(page: Page, response: { previousCount?: number; fail?: () => boolean } = {}) {
  const calls: string[] = [];
  await page.route(query, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const startDate = params.get('startDate');
    const endDate = params.get('endDate');
    calls.push(startDate + ':' + endDate);
    if (response.fail?.()) return route.fulfill({ status: 503 });
    const isCurrent = startDate === '2027-03-01' || startDate === '2027-01-01';
    const amountMinor = isCurrent ? 26000 : 11000;
    return route.fulfill({ json: { data: {
      startDate, endDate, currency: 'EUR', expenseMinor: amountMinor,
      unconvertedTransactionCount: 0, transactionCount: isCurrent ? 6 : response.previousCount ?? 4,
      accountScope: { accountIds: ['synthetic'], label: 'Cuentas sintéticas elegidas' },
      expensesByCategory: [{ categoryId: 'groceries', categoryName: 'Supermercado', amountMinor }],
    } } });
  });
  return calls;
}

test('compares the same elapsed days without a model and opens the matching local movements', async ({ page }) => {
  const calls = await stubSummaries(page);
  let assistantRequests = 0;
  await page.route('**/api/v1/assistant/chat', async (route) => { assistantRequests += 1; await route.abort(); });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/assistant');
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  await page.getByRole('link', { name: 'Comparar gasto', exact: true }).click();
  await expect(guide.getByRole('heading', { name: '¿En qué cambió mi gasto?' })).toBeFocused();
  await expect(guide.getByText('hasta el 12.')).toBeVisible();
  await guide.getByRole('button', { name: 'Comparar gasto' }).press('Enter');
  await expect(guide.getByRole('heading', { name: 'Qué cambió en tu gasto' })).toBeFocused();
  await expect(guide).toContainText('150,00');
  await expect(guide).toContainText('Supermercado');
  await expect(guide).toContainText('Cuentas sintéticas elegidas · EUR');
  expect(calls).toContain('2027-03-01:2027-03-12');
  expect(calls).toContain('2027-02-01:2027-02-12');
  expect(assistantRequests).toBe(0);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  const source = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === '/api/v1/transactions'
      && url.searchParams.get('startDate') === '2027-02-01' && url.searchParams.get('endDate') === '2027-02-12';
  });
  await guide.getByRole('link', { name: 'Ver movimientos del mes anterior' }).click();
  await source;
  await expect(page).toHaveURL(/\/movements\?startDate=2027-02-01&endDate=2027-02-12$/u);
  await expect(page.getByRole('heading', { name: 'Movimientos', level: 1 })).toBeVisible();
});

test('does not present a missing comparison as a zero, and drops old results when the month changes', async ({ page }) => {
  await stubSummaries(page, { previousCount: 0 });
  await page.goto('/assistant');
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  await guide.getByRole('button', { name: 'Comparar gasto' }).click();
  await expect(guide.getByRole('heading', { name: 'No se puede comparar el gasto' })).toBeVisible();
  await expect(guide).toContainText('Eso no confirma que el gasto fuera cero.');
  await expect(guide).not.toContainText('150,00');
  await guide.getByLabel('Mes a comparar').fill('2027-01');
  await expect(guide.getByRole('heading', { name: 'No se puede comparar el gasto' })).toHaveCount(0);
  await expect(guide.getByText('Para los meses cerrados')).toBeVisible();
});

test('reports a local error and recovers without selecting an AI provider', async ({ page }) => {
  let failing = true;
  await stubSummaries(page, { fail: () => failing });
  await page.goto('/assistant');
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  await guide.getByRole('button', { name: 'Comparar gasto' }).click();
  await expect(guide.getByRole('alert')).toContainText('No se pudo comparar el gasto');
  failing = false;
  await guide.getByRole('button', { name: 'Reintentar comparación' }).click();
  await expect(guide.getByRole('heading', { name: 'Qué cambió en tu gasto' })).toBeVisible();
  await expect(guide.getByRole('alert')).toHaveCount(0);
  await expect(page.getByLabel('Proveedor de IA')).toHaveValue('');
});

test('opens the selected monthly review without generating it automatically', async ({ page }) => {
  const reviews: { periodType: string; anchorDate: string }[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/v1/reviews/periodic' && request.method() === 'POST') {
      reviews.push(request.postDataJSON() as { periodType: string; anchorDate: string });
    }
  });
  await page.goto('/assistant');
  await page.getByLabel('Mes a comparar').fill('2026-11');
  await page.getByRole('link', { name: 'Revisar el mes', exact: true }).click();
  const task = page.getByRole('region', { name: 'Revisar el mes' });
  await expect(task.getByRole('heading', { name: 'Revisar el mes' })).toBeFocused();
  await expect(task).toContainText('noviembre de 2026');
  await task.getByRole('link', { name: 'Abrir revisión mensual' }).click();
  await expect(page).toHaveURL('/review?month=2026-11');
  await expect(page.getByLabel('Fecha de referencia de la revisión')).toHaveValue('2026-11-01');
  expect(reviews).toHaveLength(0);
  await page.getByRole('button', { name: 'Iniciar revisión' }).click();
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeVisible();
  expect(reviews).toMatchObject([{ periodType: 'monthly', anchorDate: '2026-11-01' }]);
});
