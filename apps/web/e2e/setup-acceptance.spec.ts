import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';


test('initial setup requires selecting one confirmed local budget before loading financial data', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  const budgetA = 'a'.repeat(64);
  const budgetB = 'b'.repeat(64);
  let activeKey: string | null = null;
  let switchRequests = 0;

  await page.route('**/api/v1/preferences/app', async (route) => {
    await route.fulfill({ json: { data: {
      theme: 'system', locale: 'es-ES', setupCompleted: false, analysisHistoryMonths: 12,
    } } });
  });
  await page.route('**/api/v1/budgets', async (route) => {
    await route.fulfill({ json: { data: [
      { key: budgetA, name: 'Presupuesto familiar', active: activeKey === budgetA },
      { key: budgetB, name: 'Presupuesto personal', active: activeKey === budgetB },
    ] } });
  });
  await page.route('**/api/v1/budgets/active', async (route) => {
    const body = route.request().postDataJSON() as { key?: string };
    switchRequests += 1;
    if (body.key !== budgetA && body.key !== budgetB) {
      await route.fulfill({ status: 400, json: { error: { code: 'INVALID_BUDGET_SELECTION', message: 'Presupuesto no válido.' } } });
      return;
    }
    activeKey = body.key;
    await route.fulfill({ json: { data: {
      key: activeKey,
      name: activeKey === budgetA ? 'Presupuesto familiar' : 'Presupuesto personal',
      active: true,
    } } });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Selecciona un presupuesto local' })).toBeVisible();
  const budgetSelect = page.getByLabel('Presupuesto de Actual');
  await expect(budgetSelect).toBeVisible();
  await expect(budgetSelect).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Activar presupuesto' })).toBeDisabled();
  await expect(budgetSelect.locator('option:not(:disabled)')).toHaveCount(2);
  await expect(page.getByRole('heading', { name: 'Prepara tu análisis financiero' })).toHaveCount(0);

  await budgetSelect.selectOption(budgetB);
  await page.getByRole('button', { name: 'Activar presupuesto' }).click();
  await expect(page.getByRole('heading', { name: 'Prepara tu análisis financiero' })).toBeVisible();
  expect(activeKey).toBe(budgetB);
  expect(switchRequests).toBe(1);
});

test('guided setup configures scope, analysis currency and history without changing financial records', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await page.clock.setFixedTime(new Date('2026-10-31T23:59:59Z'));

  let appPreferences = {
    theme: 'system' as const,
    locale: 'es-ES' as const,
    setupCompleted: false,
    analysisHistoryMonths: 12,
  };
  let accountScope = { mode: 'all' as 'all' | 'selected', accountIds: [] as string[] };
  const storedOverrides = { 'synthetic-account-1': 'EUR' };
  const storedRates = [{ fromCurrency: 'EUR', toCurrency: 'GBP', rate: '0.85', effectiveDate: '2026-10-01', source: 'Sintético' }];
  let currencyPreferences = { displayCurrency: 'EUR', accountCurrencyOverrides: storedOverrides, exchangeRates: storedRates };
  const savedCurrencyPayloads: unknown[] = [];
  const financialWrites: string[] = [];
  const setupSummaryQueries: string[] = [];
  let failNextCoverage = false;

  page.on('request', (requestEvent) => {
    const method = requestEvent.method();
    const pathname = new URL(requestEvent.url()).pathname;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
      /\/api\/v1\/(transactions|categories|budgets)(\/|$)/.test(pathname)) {
      financialWrites.push(method + ' ' + pathname);
    }
  });

  await page.route('**/api/v1/preferences/app', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { data: appPreferences } });
      return;
    }
    appPreferences = route.request().postDataJSON() as typeof appPreferences;
    await route.fulfill({ json: { data: appPreferences } });
  });

  await page.route('**/api/v1/preferences/accounts', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { data: {
        ...accountScope,
        label: accountScope.mode === 'all' ? 'Todas las cuentas abiertas' : 'Cuentas seleccionadas',
        activeAccountIds: accountScope.accountIds,
        accountNames: [],
      } } });
      return;
    }
    accountScope = route.request().postDataJSON() as typeof accountScope;
    await route.fulfill({ json: { data: {
      ...accountScope,
      label: accountScope.mode === 'all' ? 'Todas las cuentas abiertas' : 'Cuentas seleccionadas',
      activeAccountIds: accountScope.accountIds,
      accountNames: [],
    } } });
  });

  await page.route('**/api/v1/preferences/currency', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { data: { ...currencyPreferences, budgetCurrency: 'EUR' } } });
      return;
    }
    const body = route.request().postDataJSON() as typeof currencyPreferences;
    savedCurrencyPayloads.push(body);
    // Production accepts only writable fields. The GET/PUT response adds the budget's own currency.
    if (Object.keys(body).sort().join(',') !== 'accountCurrencyOverrides,displayCurrency,exchangeRates') {
      await route.fulfill({ status: 400, json: { error: { code: 'INVALID_REQUEST', message: 'Request parameters are invalid.' } } });
      return;
    }
    currencyPreferences = body;
    await route.fulfill({ json: { data: { ...currencyPreferences, budgetCurrency: 'EUR' } } });
  });

  await page.route('**/api/v1/setup', async (route) => route.fulfill({ json: { data: {
    activeBudgetName: 'Presupuesto sintético',
    budgetNameAvailable: true,
    actualDefaultCurrencyCode: 'EUR',
    serverVersion: '26.12.0',
    lastSuccessfulSyncAt: '2026-12-08T17:00:00.000Z',
    importHistoryStatus: 'not_recorded',
  } } }));

  await page.route('**/api/v1/reports/summary*', async (route) => {
    const url = new URL(route.request().url());
    if (!appPreferences.setupCompleted) setupSummaryQueries.push(route.request().method() + ' ' + url.search);
    if (failNextCoverage) {
      failNextCoverage = false;
      await route.fulfill({ status: 502, json: { error: { message: 'No se pudo consultar la cobertura del historial.' } } });
      return;
    }
    const startDate = url.searchParams.get('startDate') ?? '2026-10-01';
    const endDate = url.searchParams.get('endDate') ?? new Date().toISOString().slice(0, 10);
    const openCount = 3;
    const includedCount = accountScope.mode === 'all' ? openCount : accountScope.accountIds.length;
    await route.fulfill({ json: { data: {
      currency: currencyPreferences.displayCurrency,
      startDate, endDate,
      incomeMinor: 0, expenseMinor: 0, savingsMinor: 0, savingsRatePercent: null,
      uncategorizedOutflowMinor: 0, unclassifiedInflowMinor: 0,
      excludedTransferCount: 0, transactionCount: 0, unconvertedTransactionCount: 0,
      exchangeRatesUsed: [], expensesByCategory: [], incomeByCategory: [], warnings: [],
      coverage: {
        period: { startDate, endDate, temporalStatus: 'open', completeness: 'not_verified' },
        accounts: { totalCount: 3, openCount, closedCount: 0, includedCount, excludedOpenCount: openCount - includedCount, unknownCurrencyCount: 0 },
        transactions: {
          observedCount: 0, oldestObservedDate: null, newestObservedDate: null, uncategorizedCount: 0,
          unknownCurrencyCount: 0, unconvertedCount: 0, excludedTransferCount: 0,
        },
        importHistoryStatus: 'not_recorded',
      },
    } } });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Prepara tu análisis financiero' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tu presupuesto de Actual' })).toBeVisible();
  await expect(page.getByText('Presupuesto sintético', { exact: true })).toBeVisible();
  await expect(page.getByText('Qué se guarda:', { exact: true })).toBeVisible();
  for (const width of [360, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const action = await page.getByRole('button', { name: 'Continuar' }).boundingBox();
    expect(action?.height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByRole('heading', { name: 'Tu presupuesto de Actual' })).toBeFocused();
  await expect(page.locator('[aria-current="step"]')).toHaveText(/Presupuesto/);
  await page.getByRole('button', { name: 'Continuar' }).click();

  await expect(page.getByRole('heading', { name: 'Elige las cuentas que participan' })).toBeFocused();
  await expect(page.locator('[aria-current="step"]')).toHaveText(/Cuentas/);
  await page.getByRole('radio', { name: 'Seleccionar cuentas' }).check();
  await page.getByRole('checkbox', { name: /Cuenta sintética secundaria/ }).check();
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();

  await expect(page.getByRole('heading', { name: 'Elige la divisa del análisis' })).toBeVisible();
  await page.getByLabel(/Divisa para el análisis/).fill('GBP');
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();

  const coverage = page.getByRole('heading', { name: 'Define el periodo que quieres analizar' });
  await expect(coverage).toBeVisible();
  await expect(page.getByText('1 de 3 abiertas')).toBeVisible();
  const history = page.getByLabel('Historial que quieres analizar');
  failNextCoverage = true;
  await history.selectOption('6');
  await expect(page.getByRole('alert')).toContainText('No se pudo consultar la cobertura del historial.');
  await expect(page.getByText('1 de 3 abiertas')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Guardar configuración' })).toBeEnabled();
  const attempted = setupSummaryQueries.at(-1);
  const requestsBeforeRetry = setupSummaryQueries.length;
  const retryCoverage = page.getByRole('button', { name: 'Reintentar cobertura' });
  await page.clock.setFixedTime(new Date('2026-11-01T00:00:01Z'));
  await retryCoverage.press('Enter');
  await expect(coverage).toBeFocused();
  await expect(history).toHaveValue('6');
  await expect(page.getByText('1 de 3 abiertas')).toBeVisible();
  await expect(retryCoverage).toHaveCount(0);
  expect(attempted).toBe('GET ?startDate=2026-05-01&endDate=2026-10-31');
  expect(setupSummaryQueries.slice(requestsBeforeRetry)).toEqual([attempted]);
  await history.selectOption('3');
  await expect.poll(() => setupSummaryQueries.at(-1)).toBe('GET ?startDate=2026-09-01&endDate=2026-11-01');
  await history.selectOption('6');
  await expect.poll(() => setupSummaryQueries.at(-1)).toBe('GET ?startDate=2026-06-01&endDate=2026-11-01');
  await expect(page.getByText('Estado del periodo')).toBeVisible();
  await expect(page.getByText('En curso', { exact: true })).toBeVisible();
  await expect(page.getByText('No verificada', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Guardar configuración' }).click();

  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
  const completedUrl = new URL(page.url());
  await expect(page.locator('.period-panel input[type="date"]').nth(0)).toHaveValue(completedUrl.searchParams.get('startDate') ?? '');
  await expect(page.locator('.period-panel input[type="date"]').nth(1)).toHaveValue(completedUrl.searchParams.get('endDate') ?? '');
  expect(appPreferences).toMatchObject({ setupCompleted: true, analysisHistoryMonths: 6 });
  expect(accountScope).toEqual({ mode: 'selected', accountIds: ['synthetic-account-2'] });
  expect(savedCurrencyPayloads).toEqual([{ displayCurrency: 'GBP', accountCurrencyOverrides: storedOverrides, exchangeRates: storedRates }]);
  expect(financialWrites).toEqual([]);

  await page.getByRole('link', { name: 'Configuración' }).click();
  await page.getByRole('link', { name: 'Revisar configuración inicial' }).click();
  await expect(page.getByRole('heading', { name: 'Tu presupuesto de Actual' })).toBeVisible();
  await page.getByRole('button', { name: 'Volver a Configuración' }).click();
  await expect(page.getByRole('heading', { name: 'Centro de configuración' })).toBeVisible();
});
