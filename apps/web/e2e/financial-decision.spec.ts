import { expect, test } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let server: ViteDevServer;
let url: string;
let cacheDir: string;

test.beforeAll(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'personal-budget-decision-vite-'));
  server = await createServer({
    configFile: false, root: fileURLToPath(new URL('..', import.meta.url)), cacheDir,
    plugins: [react()], server: { host: '127.0.0.1', port: 0, strictPort: true },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('No se pudo iniciar el servidor sintético.');
  url = 'http://127.0.0.1:' + address.port + '/e2e/fixtures/decision-harness.html';
});

test.afterAll(async () => {
  try { await server?.close(); } finally { if (cacheDir) await rm(cacheDir, { recursive: true, force: true }); }
});

test('la agenda usa hoy y el mes siguiente incluso para informes históricos', async ({ page }) => {
  const months: string[] = [];
  await page.route('**/api/v1/intelligence/findings**', (route) =>
    route.fulfill({ json: { data: { findings: [], warnings: [] } } }));
  await page.route('**/api/v1/planning**', async (route) => {
    const month = new URL(route.request().url()).searchParams.get('month') ?? 'current';
    months.push(month);
    await route.fulfill({ json: { data: {
      asOfDate: '2026-12-30', currency: 'EUR',
      history: { monthlyIncomeMinor: 0, monthlyExpenseMinor: 0, assumptions: [], warnings: [] },
      calendarItems: month === '2027-01' ? [{
        id: 'actual:transaction-without-payee', source: 'actual_transaction', title: 'Movimiento registrado',
        date: '2027-01-02', amountMinor: 100, direction: 'expense', currency: 'EUR',
      }] : [],
      warnings: [],
    } } });
  });
  await page.goto(url);
  await expect(page.getByText('Movimiento registrado')).toBeVisible();
  await page.getByRole('button', { name: 'Ver movimiento' }).click();
  await expect(page.locator('output')).toHaveText('actual:transaction-without-payee');
  await page.getByRole('button', { name: 'Periodo anterior' }).click();
  await expect.poll(() => months.length).toBe(4);
  expect(months).toEqual(['current', '2027-01', 'current', '2027-01']);
});

test('abrir un movimiento previsto usa su identificador, no el título alternativo', async ({ page }) => {
  const queries: URL[] = [];
  await page.route('**/ready', (route) => route.fulfill({ json: { data: { status: 'ready' } } }));
  await page.route('**/api/v1/**', async (route) => {
    const request = new URL(route.request().url());
    const summary = {
      startDate: request.searchParams.get('startDate') ?? '2026-12-01',
      endDate: request.searchParams.get('endDate') ?? '2026-12-31',
      currency: 'EUR', incomeMinor: 0, expenseMinor: 0, savingsMinor: 0, savingsRatePercent: null,
      uncategorizedOutflowMinor: 0, unclassifiedInflowMinor: 0, excludedTransferCount: 0,
      transactionCount: 0, expensesByCategory: [], incomeByCategory: [], warnings: [],
      unconvertedTransactionCount: 0, exchangeRatesUsed: [],
    };
    let data: unknown;
    if (request.pathname === '/api/v1/accounts' || request.pathname === '/api/v1/categories') data = [];
    else if (request.pathname === '/api/v1/preferences/currency') data = { displayCurrency: 'EUR', accountCurrencyOverrides: {}, exchangeRates: [] };
    else if (request.pathname === '/api/v1/preferences/accounts') data = { mode: 'all', accountIds: [] };
    else if (request.pathname === '/api/v1/preferences/app') data = { theme: 'light', locale: 'es-ES' };
    else if (request.pathname === '/api/v1/reports/summary') data = summary;
    else if (request.pathname === '/api/v1/intelligence/findings') data = { findings: [], warnings: [] };
    else if (request.pathname === '/api/v1/planning') data = {
      asOfDate: '2026-12-30', currency: 'EUR',
      history: { monthlyIncomeMinor: 0, monthlyExpenseMinor: 0, assumptions: [], warnings: [] },
      calendarItems: [{ id: 'actual:transaction-without-payee', source: 'actual_transaction',
        title: 'Movimiento registrado', date: '2027-01-02', amountMinor: 100, direction: 'expense', currency: 'EUR' }],
      warnings: [],
    };
    else if (request.pathname === '/api/v1/transactions') { queries.push(request); data = []; }
    else return route.fulfill({ status: 503, json: { error: { message: 'Servicio sintético no configurado.' } } });
    await route.fulfill({ json: { data } });
  });
  await page.goto(url + '?app=1');
  await page.getByRole('button', { name: 'Ver movimiento' }).click();
  await expect.poll(() => queries.at(-1)?.searchParams.get('transactionId')).toBe('transaction-without-payee');
  expect(queries.at(-1)?.searchParams.has('search')).toBe(false);
  expect(queries.at(-1)?.searchParams.get('startDate')).toBe('2027-01-02');
});
