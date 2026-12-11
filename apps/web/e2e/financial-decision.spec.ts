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
