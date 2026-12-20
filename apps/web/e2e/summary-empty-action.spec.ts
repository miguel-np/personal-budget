import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const accountId = 'synthetic-account-1';
const accountIds = [accountId];
const startDate = '2026-03-01';
const endDate = '2026-03-31';
const entry = '/?startDate=' + startDate + '&endDate=' + endDate;
const empty = {
  transactionCount: 0, unconvertedTransactionCount: 0, excludedTransferCount: 0,
  incomeMinor: 0, expenseMinor: 0, savingsMinor: 0, savingsRatePercent: null,
  expensesByCategory: [], incomeByCategory: [],
  coverage: { accounts: { includedCount: 1, unknownCurrencyCount: 0 },
    transactions: { observedCount: 0, unconvertedCount: 0, excludedTransferCount: 0 } },
  accountScope: { mode: 'selected', accountIds, accountNames: ['Cuenta sintética'], label: 'Cuentas seleccionadas: Cuenta sintética' },
};

async function routeSummary(page: Page, response: Record<string, unknown> | null, wait?: Promise<void>) {
  await page.route(/\/api\/v1\/reports\/summary\?/, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('startDate') !== startDate || params.get('endDate') !== endDate) return route.continue();
    if (wait) await wait;
    if (!response) return route.fulfill({ status: 503, json: { error: { message: 'No se pudo leer el periodo.' } } });
    const upstream = await route.fetch();
    const payload = await upstream.json();
    return route.fulfill({ response: upstream, json: { data: { ...payload.data, ...empty, ...response } } });
  });
}

const action = (page: Page) => page.getByRole('link', { name: 'Ir a Movimientos' });

test.beforeEach(async ({ request }) => {
  await request.post(fixture + '/__test__/reset');
  await request.put(fixture + '/api/v1/preferences/accounts', { data: { mode: 'selected', accountIds } });
});

test('guides a verified empty period while preserving its account scope', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const writes: string[] = [];
  page.on('request', (req) => {
    if (new URL(req.url()).pathname.startsWith('/api/') && req.method() !== 'GET') writes.push(req.method());
  });
  await routeSummary(page, {});
  await page.goto(entry);
  await expect(page.getByText('No se encontraron movimientos en las cuentas incluidas')).toBeVisible();
  expect(await action(page).evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await action(page).press('Enter');
  await expect(page).toHaveURL('/movements');
  await expect(page.getByRole('button', { name: 'Importar un extracto' })).toBeVisible();
  expect((await (await request.get(fixture + '/api/v1/preferences/accounts')).json()).data.accountIds).toEqual(accountIds);
  expect(writes).toEqual([]);
});

for (const [label, overrides] of [
  ['transfer-only', { excludedTransferCount: 1 }],
  ['unconverted', { transactionCount: 1, unconvertedTransactionCount: 1 }],
  ['missing coverage', { coverage: null }],
  ['unknown account currency', { coverage: { ...empty.coverage, accounts: { includedCount: 1, unknownCurrencyCount: 1 } } }],
  ['other account scope', { accountScope: { ...empty.accountScope, accountIds: ['synthetic-account-2'] } }],
  ['no included accounts', { accountScope: { ...empty.accountScope, accountIds: [] } }],
  ['other period', { endDate: '2026-03-29' }],
] as const) {
  test('does not advertise absence when the report has ' + label, async ({ page }) => {
    await routeSummary(page, overrides);
    await page.goto(entry);
    await expect(page.getByRole('article', { name: 'Balance del periodo' })).toBeVisible();
    await expect(action(page)).toHaveCount(0);
  });
}

test('does not invite entering movements for a strictly future period', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 1, 28, 12));
  await routeSummary(page, {});
  await page.goto(entry);
  await expect(page.getByText('No se encontraron movimientos en las cuentas incluidas')).toBeVisible();
  await expect(action(page)).toHaveCount(0);
});

test('remains quiet while the period is loading or if it fails', async ({ page }) => {
  let release = () => {};
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await routeSummary(page, null, wait);
  await page.goto(entry);
  await expect(page.getByText('Cargando datos locales…', { exact: true }).first()).toBeVisible();
  await expect(action(page)).toHaveCount(0);
  release();
  await expect(page.getByText('No se pudo leer el periodo.')).toBeVisible();
  await expect(action(page)).toHaveCount(0);
});
