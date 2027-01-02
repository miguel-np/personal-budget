import { expect, test } from '@playwright/test';

test.use({ timezoneId: 'UTC' });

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
  await expect(page.getByRole('heading', { name: 'Elige tu presupuesto' })).toBeVisible();
  const logo = page.locator('.setup-wizard .brand-mark');
  await expect(logo).toBeVisible();
  await expect(logo).toHaveJSProperty('naturalWidth', 64);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/personal-budget.svg');
  const budgetSelect = page.getByLabel('Presupuesto local');
  await expect(budgetSelect).toBeVisible();
  await expect(budgetSelect).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Activar presupuesto' })).toBeDisabled();
  await expect(budgetSelect.locator('option:not(:disabled)')).toHaveCount(2);
  await expect(page.getByRole('heading', { name: 'Tu primer resumen' })).toHaveCount(0);

  await budgetSelect.selectOption(budgetB);
  await page.getByRole('button', { name: 'Activar presupuesto' }).click();
  await expect(page.getByRole('heading', { name: 'Tu primer resumen' })).toBeVisible();
  expect(activeKey).toBe(budgetB);
  expect(switchRequests).toBe(1);
});

test('opening the first summary preserves existing preferences and can be retried', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  const scope = { mode: 'selected', accountIds: ['synthetic-account-2'] };
  const currency = { displayCurrency: 'GBP', accountCurrencyOverrides: {}, exchangeRates: [] };
  expect((await request.put(fixtureApi + '/api/v1/preferences/accounts', { data: scope })).ok()).toBe(true);
  expect((await request.put(fixtureApi + '/api/v1/preferences/currency', { data: currency })).ok()).toBe(true);
  expect((await request.put(fixtureApi + '/api/v1/preferences/app', { data: { setupCompleted: false, analysisHistoryMonths: 6 } })).ok()).toBe(true);
  let failSave = true;
  await page.route('**/api/v1/preferences/app', async (route) => {
    if (failSave && route.request().method() === 'PUT') {
      failSave = false;
      return route.fulfill({ status: 503, json: { error: { message: 'No se pudo guardar la configuración.' } } });
    }
    return route.continue();
  });
  await page.goto('/');
  await expect(page.getByText('1 cuenta seleccionada')).toBeVisible();
  await expect(page.getByText(/\(GBP\)/)).toBeVisible();
  await expect(page.getByText('Últimos 6 meses')).toBeVisible();
  const start = page.getByRole('button', { name: 'Ver mi resumen' });
  await start.click();
  await expect(page.getByRole('alert')).toHaveText('No se pudo guardar la configuración.');
  await start.click();
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Personal Budget, ir al resumen' }).locator('.brand-mark'))
    .toHaveJSProperty('naturalWidth', 64);
  expect((await (await request.get(fixtureApi + '/api/v1/preferences/accounts')).json()).data).toMatchObject(scope);
  expect((await (await request.get(fixtureApi + '/api/v1/preferences/currency')).json()).data).toMatchObject(currency);
  expect((await (await request.get(fixtureApi + '/api/v1/preferences/app')).json()).data).toMatchObject({ setupCompleted: true, analysisHistoryMonths: 6 });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bienvenido a Personal Budget' })).toHaveCount(0);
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
  const completedSummaryQueries: string[] = [];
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
    else completedSummaryQueries.push(url.search);
    if (failNextCoverage) {
      failNextCoverage = false;
      await route.fulfill({ status: 502, json: { error: { message: 'No se pudo consultar la cobertura del historial.' } } });
      return;
    }
    const startDate = url.searchParams.get('startDate') ?? '2026-10-01';
    const endDate = url.searchParams.get('endDate') ?? new Date().toISOString().slice(0, 10);
    const unconvertedCount = startDate === '2026-09-01' ? 2 : 0;
    const openCount = 3;
    const includedCount = accountScope.mode === 'all' ? openCount : accountScope.accountIds.length;
    await route.fulfill({ json: { data: {
      currency: currencyPreferences.displayCurrency,
      startDate, endDate,
      incomeMinor: 0, expenseMinor: 0, savingsMinor: 0, savingsRatePercent: null,
      uncategorizedOutflowMinor: 0, unclassifiedInflowMinor: 0,
      excludedTransferCount: 0, transactionCount: unconvertedCount, unconvertedTransactionCount: unconvertedCount,
      exchangeRatesUsed: [], expensesByCategory: [], incomeByCategory: [], warnings: [],
      coverage: {
        period: { startDate, endDate, temporalStatus: 'open', completeness: 'not_verified' },
        accounts: { totalCount: 3, openCount, closedCount: 0, includedCount, excludedOpenCount: openCount - includedCount, unknownCurrencyCount: 0 },
        transactions: {
          observedCount: unconvertedCount + (unconvertedCount ? 1 : 0), oldestObservedDate: unconvertedCount ? '2026-10-10' : null,
          newestObservedDate: unconvertedCount ? '2026-10-12' : null, uncategorizedCount: 0,
          unknownCurrencyCount: unconvertedCount, unconvertedCount, excludedTransferCount: 0,
          excludedOpeningBalanceCount: unconvertedCount ? 1 : 0,
        },
        importHistoryStatus: 'not_recorded',
      },
    } } });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Tu primer resumen' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bienvenido a Personal Budget' })).toBeVisible();
  await expect(page.getByText('Presupuesto sintético', { exact: true })).toBeVisible();
  await expect(page.getByText('Versión del servidor')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Personalizar análisis' })).toBeVisible();
  for (const width of [360, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const action = await page.getByRole('button', { name: 'Ver mi resumen' }).boundingBox();
    expect(action?.height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByRole('heading', { name: 'Bienvenido a Personal Budget' })).toBeFocused();
  await expect(page.locator('[aria-current="step"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Personalizar análisis' }).click();

  await expect(page.getByRole('heading', { name: 'Elige las cuentas que quieres analizar' })).toBeFocused();
  await expect(page.locator('[aria-current="step"]')).toHaveText(/Cuentas/);
  await page.getByRole('radio', { name: 'Seleccionar cuentas' }).check();
  await page.getByRole('checkbox', { name: /Cuenta sintética secundaria/ }).check();
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();

  await expect(page.getByRole('heading', { name: 'Elige la moneda del resumen' })).toBeVisible();
  await page.getByLabel(/Moneda del resumen/).fill('GBP');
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
  await page.setViewportSize({ width: 320, height: 900 });
  await history.selectOption('3');
  await expect.poll(() => setupSummaryQueries.at(-1)).toBe('GET ?startDate=2026-09-01&endDate=2026-11-01');
  await expect(page.getByText('Cuentas incluidas', { exact: true })).toBeVisible();
  await expect(page.getByText('Movimientos encontrados', { exact: true })).toBeVisible();
  await expect(page.getByText('Último movimiento encontrado', { exact: true })).toBeVisible();
  await expect(page.getByText('Movimientos sin conversión: 2.', { exact: true })).toBeVisible();
  await expect(page.getByText('No se incluyen en los importes del resumen.')).toBeVisible();
  await expect(page.getByText('Puede haber movimientos o extractos pendientes en este periodo.', { exact: false })).toBeVisible();
  const details = page.locator('.setup-coverage-details');
  const disclosure = details.getByText('Ver detalle de los datos', { exact: true });
  const requestsBeforeDisclosure = setupSummaryQueries.length;
  await expect(details).not.toHaveAttribute('open');
  await expect(details.getByText('Estado del periodo')).toBeHidden();
  await disclosure.press('Enter');
  await expect(disclosure).toBeFocused();
  await expect(details.getByText('En curso', { exact: true })).toBeVisible();
  await expect(details.getByText('Saldos iniciales (no son ingresos ni gastos)', { exact: true })).toBeVisible();
  await expect(details.locator('div').filter({ hasText: 'Saldos iniciales (no son ingresos ni gastos)' }).last().locator('strong')).toHaveText('1');
  await expect(details.getByText('Movimientos sin conversión', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await disclosure.press('Space');
  await expect(details).not.toHaveAttribute('open');
  expect(setupSummaryQueries).toHaveLength(requestsBeforeDisclosure);
  await history.selectOption('6');
  await expect.poll(() => setupSummaryQueries.at(-1)).toBe('GET ?startDate=2026-06-01&endDate=2026-11-01');
  await expect(page.getByText('Movimientos sin conversión: 2.', { exact: true })).toHaveCount(0);
  await expect(disclosure).toBeVisible();
  await disclosure.press('Enter');
  await expect(details.getByText('Movimientos sin conversión', { exact: true })).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-12-08T12:00:00Z'));
  await history.selectOption('3');
  await expect.poll(() => setupSummaryQueries.at(-1)).toBe('GET ?startDate=2026-10-01&endDate=2026-12-08');
  await history.selectOption('12');
  await expect.poll(() => setupSummaryQueries.at(-1)).toBe('GET ?startDate=2026-01-01&endDate=2026-12-08');
  await expect(page.getByText('1 de 3 abiertas')).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-12-09T00:00:01Z'));
  await page.getByRole('button', { name: 'Guardar configuración' }).click();

  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
  const completedUrl = new URL(page.url());
  expect(completedUrl.search).toBe('?startDate=2026-01-01&endDate=2026-12-08');
  await expect.poll(() => completedSummaryQueries).toContain(completedUrl.search);
  await expect(page.locator('.period-panel input[type="date"]').nth(0)).toHaveValue(completedUrl.searchParams.get('startDate') ?? '');
  await expect(page.locator('.period-panel input[type="date"]').nth(1)).toHaveValue(completedUrl.searchParams.get('endDate') ?? '');
  expect(appPreferences).toMatchObject({ setupCompleted: true, analysisHistoryMonths: 12 });
  expect(accountScope).toEqual({ mode: 'selected', accountIds: ['synthetic-account-2'] });
  expect(savedCurrencyPayloads).toEqual([{ displayCurrency: 'GBP', accountCurrencyOverrides: storedOverrides, exchangeRates: storedRates }]);
  expect(financialWrites).toEqual([]);

  await page.getByRole('link', { name: 'Configuración' }).click();
  await page.getByRole('link', { name: 'Revisar configuración inicial' }).click();
  await expect(page.getByRole('heading', { name: 'Preferencias actuales' })).toBeVisible();
  await page.getByText('Datos del presupuesto').click();
  await expect(page.getByText('Versión del servidor')).toBeVisible();
  await page.getByRole('button', { name: 'Volver a Configuración' }).click();
  await expect(page.getByRole('heading', { name: 'Centro de configuración' })).toBeVisible();
});

for (const context of [
  { path: '/', completed: false, heading: 'Bienvenido a Personal Budget' },
  { path: '/', completed: true, heading: 'Resumen financiero' },
  { path: '/setup', completed: true, heading: 'Personaliza tu análisis' },
  { path: '/setup', completed: false, heading: 'Bienvenido a Personal Budget' },
] as const) {
  test('recovers readiness without skipping setup: ' + context.path + '/' + context.completed, async ({ page, request }) => {
    await request.post(fixtureApi + '/__test__/reset');
    await page.setViewportSize({ width: 320, height: 900 });
    let readiness = 0;
    let budgetReads = 0;
    const writes: string[] = [];
    page.on('request', (entry) => {
      const path = new URL(entry.url()).pathname;
      if (path === '/api/v1/budgets' && entry.method() === 'GET') budgetReads += 1;
      if (path.startsWith('/api/') && entry.method() !== 'GET') writes.push(path);
    });
    await page.route('**/ready', async (route) => {
      readiness += 1;
      if (readiness !== 1) return route.continue();
      return context.path === '/setup' && context.completed
        ? route.fulfill({ status: 503, json: { status: 'not_configured' } })
        : route.fulfill({ status: 503, contentType: 'text/plain', body: 'Unavailable' });
    });
    await page.route('**/api/v1/preferences/app', (route) => route.fulfill({ json: { data: {
      theme: 'system', locale: 'es-ES', setupCompleted: context.completed, analysisHistoryMonths: 12,
    } } }));

    await page.goto(context.path);
    await expect(page.getByRole('heading', { name: 'Configuración inicial', exact: true })).toBeFocused();
    await expect(page.getByRole('alert')).toContainText('No se pudo comprobar la conexión local para abrir la configuración.');
    await expect(page.getByRole('heading', { name: context.heading, exact: true })).toHaveCount(0);
    expect(readiness).toBe(1);
    expect(budgetReads).toBe(0);
    expect(writes).toEqual([]);

    const retry = page.getByRole('button', { name: 'Reintentar', exact: true });
    if (context.path === '/setup' && context.completed) await retry.dispatchEvent('click');
    else await retry.press('Enter');
    const destination = page.getByRole('heading', { name: context.heading, exact: true });
    await expect(destination).toBeVisible();
    if (context.path === '/' && context.completed) await expect(page.getByRole('main')).toBeFocused();
    else await expect(destination).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Sección no encontrada' })).toHaveCount(0);
    await expect(page).toHaveURL(context.path);
    await expect.poll(() => readiness).toBe(context.path === '/' && context.completed ? 3 : 2);
    expect(budgetReads).toBe(1);
    expect(writes).toEqual([]);
  });
}

test('direct setup retains the recovery route if preferences fail after successful readiness', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  let reads = 0;
  const writes: string[] = [];
  page.on('request', (entry) => {
    if (new URL(entry.url()).pathname.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method());
  });
  await page.route('**/api/v1/preferences/app', (route) => {
    reads += 1;
    return reads === 1
      ? route.fulfill({ status: 503, json: { error: { message: 'No se pudieron leer las preferencias.' } } })
      : route.continue();
  });
  await page.goto('/setup');
  await expect(page.getByRole('alert')).toContainText('No se pudieron leer las preferencias.');
  await expect(page.getByRole('heading', { name: 'Configuración inicial', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Reintentar', exact: true }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Personaliza tu análisis' })).toBeFocused();
  await expect(page).toHaveURL('/setup');
  expect(reads).toBe(2);
  expect(writes).toEqual([]);
});

test('retry does not steal focus after the person moves it during the readiness check', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await page.setViewportSize({ width: 320, height: 900 });
  const held = Promise.withResolvers<void>();
  let readiness = 0;
  await page.route('**/ready', async (route) => {
    readiness += 1;
    if (readiness === 1) return route.fulfill({ status: 503, body: '' });
    await held.promise;
    return route.continue();
  });
  await page.goto('/setup');
  await expect(page.getByRole('heading', { name: 'Configuración inicial', exact: true })).toBeFocused();
  // Model real focus moving to a different control outside this short-lived loading panel.
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.id = 'external-focus-fixture';
    button.textContent = 'Otro control';
    document.body.append(button);
  });
  const otherControl = page.getByRole('button', { name: 'Otro control' });
  try {
    await page.getByRole('button', { name: 'Reintentar', exact: true }).press('Enter');
    await expect.poll(() => readiness).toBe(2);
    // The request can start before React unmounts the recovery panel. Wait for
    // the actual loading surface so Tab models the user's next available control.
    await expect(page.getByRole('button', { name: 'Reintentar', exact: true })).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(otherControl).toBeFocused();
  } finally { held.resolve(); }
  await expect(page.getByRole('heading', { name: 'Personaliza tu análisis' })).toBeVisible();
  await expect(otherControl).toBeFocused();
  expect(readiness).toBe(2);
});

test('official not configured status still shows navigation and how to connect from home', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await request.post(fixtureApi + '/__test__/mode', { data: { readiness: 'not_configured' } });
  let readiness = 0;
  let budgets = 0;
  const writes: string[] = [];
  page.on('request', (entry) => {
    const path = new URL(entry.url()).pathname;
    if (path === '/ready') readiness += 1;
    if (path === '/api/v1/budgets') budgets += 1;
    if (path.startsWith('/api/') && entry.method() !== 'GET') writes.push(path);
  });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('No hay un presupuesto conectado');
  await expect(page.getByRole('link', { name: 'Movimientos', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Configuración inicial', exact: true })).toHaveCount(0);
  expect(readiness).toBe(2);
  expect(budgets).toBe(0);
  expect(writes).toEqual([]);
});

test('a report deep link retains its route and dates after the normal readiness fallback', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  let reads = 0;
  const writes: string[] = [];
  page.on('request', (entry) => {
    if (new URL(entry.url()).pathname.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method());
  });
  await page.route('**/ready', (route) => {
    reads += 1;
    return reads === 1 ? route.fulfill({ status: 503, body: '' }) : route.continue();
  });
  const url = '/reports?startDate=2026-04-01&endDate=2026-04-30';
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'Informes', level: 1 })).toBeVisible();
  await expect(page.locator('.report-context dd').first()).toHaveText('1 abr 2026 a 30 abr 2026');
  await expect(page).toHaveURL(url);
  expect(reads).toBe(2);
  expect(writes).toEqual([]);
});
