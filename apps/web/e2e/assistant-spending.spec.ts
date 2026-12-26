import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const query = '**/api/v1/reports/summary?*';

test.beforeEach(async ({ request, page }) => {
  await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date('2027-03-12T12:00:00Z'));
});

type ObservedDates = { oldestObservedDate: string | null; newestObservedDate: string | null };

async function stubSummaries(page: Page, response: { previousCount?: number; fail?: () => boolean; observed?: readonly [ObservedDates, ObservedDates] } = {}) {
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
      ...(response.observed ? { coverage: { transactions: response.observed[isCurrent ? 0 : 1] } } : {}),
      expensesByCategory: [
        { categoryId: 'synthetic-food', categoryName: 'Supermercado', amountMinor },
        { categoryId: 'synthetic-restaurants', categoryName: 'Restaurantes', amountMinor: isCurrent ? 200 : 1200 },
        { categoryId: null, categoryName: 'Sin categoría', amountMinor: isCurrent ? 300 : 500 },
      ],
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
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
  await page.getByRole('link', { name: 'Comparar mis gastos', exact: true }).click();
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
  await guide.getByRole('link', { name: 'Ver movimientos del mes anterior', exact: true }).click();
  await source;
  await expect(page).toHaveURL(/\/movements\?startDate=2027-02-01&endDate=2027-02-12$/u);
  await expect(page.getByRole('heading', { name: 'Movimientos', level: 1 })).toBeVisible();
});

test('opens category evidence with its period and no inherited filters using the keyboard', async ({ page }) => {
  await stubSummaries(page);
  await page.setViewportSize({ width: 320, height: 640 });
  const writes: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.url());
  });
  const filterPanel = page.locator('.movement-filter-details');
  const category = filterPanel.getByRole('combobox', { name: 'Categoría', exact: true });
  const openFilters = async () => {
    await expect(filterPanel).toHaveJSProperty('open', false);
    await filterPanel.locator('summary').press('Enter');
    await expect(filterPanel).toHaveJSProperty('open', true);
  };
  await page.goto('/movements');
  await openFilters();
  await category.selectOption('synthetic-restaurants');
  await expect(category).toHaveValue('synthetic-restaurants');
  await page.getByRole('navigation', { name: 'Secciones de la aplicación' })
    .getByRole('link', { name: 'Asistente', exact: true }).click();
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  await guide.getByRole('button', { name: 'Comparar gasto' }).press('Enter');
  await expect(guide.getByRole('link', { name: 'Ver movimientos del mes anterior: Restaurantes' })).toHaveAttribute('href', '/movements?startDate=2027-02-01&endDate=2027-02-12&categoryId=synthetic-restaurants');
  await expect(guide.getByRole('link', { name: /movimientos.*sin categoría/iu })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await guide.getByRole('link', { name: 'Ver movimientos del mes anterior', exact: true }).focus();
  await page.keyboard.press('Tab');
  const current = guide.getByRole('link', { name: 'Ver movimientos del mes elegido: Supermercado' });
  await expect(current).toBeFocused();
  const response = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/v1/transactions'
      && url.searchParams.get('startDate') === '2027-03-01' && url.searchParams.get('endDate') === '2027-03-12';
  });
  await page.keyboard.press('Enter');
  const movements = await response;
  expect(movements.ok()).toBe(true);
  const filters = new URL(movements.url()).searchParams;
  expect(filters.get('categoryId')).toBe('synthetic-food');
  for (const filter of ['accountId', 'search', 'uncategorized', 'transactionId']) expect(filters.has(filter)).toBe(false);
  await expect(page.getByRole('heading', { name: 'Movimientos', level: 1 })).toBeFocused();
  await openFilters();
  await expect(category).toHaveValue('synthetic-food');
  await page.reload();
  await openFilters();
  await expect(category).toHaveValue('synthetic-food');
  await page.goBack();
  await expect(page).toHaveURL('/assistant');
  await page.goForward();
  await openFilters();
  await expect(category).toHaveValue('synthetic-food');
  expect(writes).toEqual([]);
});

test('distinguishes selected periods from observed dates at 320px without additional requests', async ({ page }) => {
  const calls = await stubSummaries(page, { observed: [
    { oldestObservedDate: '2027-03-04', newestObservedDate: '2027-03-09' },
    { oldestObservedDate: '2027-02-01', newestObservedDate: '2027-02-12' },
  ] });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/assistant');
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  await guide.getByRole('button', { name: 'Comparar gasto' }).press('Enter');
  await expect(guide.getByRole('heading', { name: 'Qué cambió en tu gasto' })).toBeFocused();
  await expect(guide.getByText('Mes elegido · 1 mar 2027 a 12 mar 2027')).toBeVisible();
  const disclosure = guide.getByText('Cómo se hizo la comparación', { exact: true });
  const callsBeforeDisclosure = calls.length;
  await disclosure.press('Enter');
  await expect(disclosure).toBeFocused();
  for (const label of ['Primera fecha: 4 mar 2027', 'Última fecha: 9 mar 2027', 'Primera fecha: 1 feb 2027', 'Última fecha: 12 feb 2027']) {
    await expect(guide.getByText(label, { exact: true })).toBeVisible();
  }
  await expect(guide.getByText(/No confirman que el historial esté completo/u)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(calls).toHaveLength(callsBeforeDisclosure);
});

test('does not present a missing comparison as a zero, and drops old results when the month changes', async ({ page }) => {
  await stubSummaries(page, { previousCount: 0 });
  await page.goto('/assistant');
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  await guide.getByRole('button', { name: 'Comparar gasto' }).click();
  await expect(guide.getByRole('heading', { name: 'No se puede comparar el gasto' })).toBeVisible();
  await expect(guide).toContainText('Eso no confirma que el gasto fuera cero.');
  await expect(guide).not.toContainText('150,00');
  await guide.getByText('Cómo se hizo la comparación', { exact: true }).press('Enter');
  await expect(guide.getByText('Fechas no disponibles.', { exact: true })).toHaveCount(2);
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
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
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

test('shows only verified recorded spending when the other month has no activity', async ({ page }) => {
  const cases = [
    { current: 26000, prior: null, key: 'Mes elegido', amount: /^Gasto neto registrado: 260,00\s*€$/u },
    { current: null, prior: 26000, key: 'Mes anterior', amount: /^Gasto neto registrado: 260,00\s*€$/u },
    { current: 0, prior: null, key: 'Mes elegido', amount: /^Gasto neto registrado: 0,00\s*€$/u },
    { current: 26000, prior: null, otherScope: true },
    { current: 26000, prior: null, noScope: true },
    { current: 26000, prior: null, otherCurrency: true },
    { current: 26000, prior: null, otherScope: true, unconverted: 1 },
    { current: 26000, prior: null, otherCurrency: true, unconverted: 1 },
    { current: 26000, prior: null, unconverted: 1 },
    { current: null, prior: null },
    { current: 26000, prior: null, activity: 1.5 },
    { current: Number.MAX_SAFE_INTEGER + 1, prior: null },
  ];
  let scenario = cases[0]!;
  const calls: string[] = [];
  await page.route(query, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const startDate = params.get('startDate');
    const endDate = params.get('endDate');
    if (endDate?.endsWith('-12')) calls.push(route.request().method() + ':' + startDate);
    const isCurrent = startDate === '2027-03-01';
    const value = isCurrent ? scenario.current : scenario.prior;
    return route.fulfill({ json: { data: {
      startDate, endDate, currency: !isCurrent && scenario.otherCurrency ? 'USD' : 'EUR',
      expenseMinor: value ?? 0, transactionCount: value === null ? 0 : scenario.activity ?? 6,
      unconvertedTransactionCount: isCurrent ? scenario.unconverted ?? 0 : 0,
      accountScope: { accountIds: !isCurrent && scenario.noScope ? [] : [!isCurrent && scenario.otherScope ? 'different' : 'synthetic'], label: 'Cuentas sintéticas' },
      expensesByCategory: [],
    } } });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/assistant');
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  const result = guide.locator('.assistant-spending-result');
  const amount = result.getByText(/^Gasto neto registrado:/u);
  const empty = result.getByText('Sin ingresos ni gastos registrados', { exact: true });
  for (const candidate of cases) {
    scenario = candidate;
    calls.splice(0);
    await guide.getByRole('button', { name: 'Comparar gasto' }).press('Enter');
    await expect(result.getByRole('heading', { name: 'No se puede comparar el gasto' })).toBeFocused();
    if (candidate.amount) {
      const row = result.locator('.assistant-stats > div').filter({ has: page.getByText(new RegExp('^' + candidate.key)) });
      await expect(row.getByText(/^Gasto neto registrado:/u)).toHaveText(candidate.amount);
      await expect(amount).toHaveCount(1);
      await expect(empty).toHaveCount(1);
      await expect(row.getByText('Sin ingresos ni gastos registrados', { exact: true })).toHaveCount(0);
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await amount.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await expect(amount).toBeInViewport({ ratio: 0.99 });
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      }
    } else {
      await expect(amount).toHaveCount(0);
      await expect(empty).toHaveCount(0);
    }
    await expect(result.getByText('Categorías que más cambiaron', { exact: true })).toHaveCount(0);
    await expect(result.getByRole('link', { name: /^Ver movimientos del mes/u })).toHaveCount(candidate.otherScope || candidate.noScope ? 0 : 2);
    if (candidate.otherScope || candidate.noScope) {
      const message = candidate.noScope ? 'No hay cuentas incluidas.' : 'Los periodos no usan las mismas cuentas.';
      await expect(result.getByText(message, { exact: false })).toBeVisible();
      await expect(result.locator('.assistant-financial-period')).toHaveCount(0);
    }
    await expect(result.getByRole('link', { name: 'Revisar divisas y conversiones' })).toHaveCount(candidate.unconverted && !candidate.otherScope && !candidate.otherCurrency ? 1 : 0);
    expect(calls.sort()).toEqual(['GET:2027-02-01', 'GET:2027-03-01']);
  }
});

test('opens currency settings by keyboard only when movements need conversion', async ({ page, context, request }) => {
  const calls: string[] = [];
  const writes: string[] = [];
  const scopeUrl = fixture + '/api/v1/preferences/accounts';
  const scope = { mode: 'selected', accountIds: ['synthetic-account-1'] };
  const preset = await request.put(scopeUrl, { data: scope });
  expect(preset.ok()).toBe(true);
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/assistant/chat' || (path.startsWith('/api/') && request.method() !== 'GET')) writes.push(path);
  });
  await page.route(query, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const startDate = params.get('startDate');
    const endDate = params.get('endDate');
    calls.push(startDate + ':' + endDate);
    return route.fulfill({ json: { data: {
      startDate, endDate, currency: 'EUR', expenseMinor: 26000, transactionCount: 6,
      unconvertedTransactionCount: startDate === '2026-11-01' ? 1 : 0,
      accountScope: { accountIds: scope.accountIds, label: 'Cuentas seleccionadas: Cuenta sintética' },
      expensesByCategory: [],
    } } });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/assistant?source=fixture#assistant-spending-heading');
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  const month = guide.getByLabel('Mes a comparar');
  await month.fill('2026-11');
  await guide.getByRole('button', { name: 'Comparar gasto' }).press('Enter');
  await expect(guide.getByRole('heading', { name: 'No se puede comparar el gasto' })).toBeFocused();
  const recovery = guide.getByRole('link', { name: 'Revisar divisas y conversiones' });
  const settingsHref = '/settings?spendingMonth=2026-11#settings-currency';
  await expect(recovery).toHaveAttribute('href', settingsHref);
  await page.keyboard.press('Tab');
  await expect(recovery).toBeFocused();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await recovery.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(recovery).toBeInViewport({ ratio: 0.99 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  const comparedPeriods = () => calls.filter((call) => /2026-(10|11)-01/u.test(call)).sort();
  const expectedPeriods = ['2026-10-01:2026-10-31', '2026-11-01:2026-11-30'];
  expect(comparedPeriods()).toEqual(expectedPeriods);
  const [newTab] = await Promise.all([context.waitForEvent('page'), recovery.click({ modifiers: ['Control'] })]);
  await newTab.waitForURL(settingsHref);
  await expect(page).toHaveURL('/assistant?source=fixture#assistant-spending-heading');
  await expect(recovery).toBeVisible();
  await newTab.close();

  await recovery.press('Enter');
  await expect(page).toHaveURL(settingsHref);
  const currencyHeading = page.getByRole('heading', { name: 'Divisa de análisis y conversiones' });
  await expect(currencyHeading).toBeFocused();
  expect(comparedPeriods()).toEqual(expectedPeriods);

  await page.goBack();
  await expect(page).toHaveURL('/assistant?source=fixture&spendingMonth=2026-11#assistant-spending-heading');
  await expect(month).toHaveValue('2026-11');
  await expect(guide.locator('.assistant-spending-result')).toHaveCount(0);
  expect(comparedPeriods()).toEqual(expectedPeriods);

  await page.goForward();
  await expect(page).toHaveURL(settingsHref);
  await expect(currencyHeading).toBeFocused();
  const back = page.getByRole('link', { name: 'Volver a comparar gasto' });
  await page.keyboard.press('Tab');
  await expect(back).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/assistant?spendingMonth=2026-11#assistant-spending-heading');
  await expect(guide.getByRole('heading', { name: '¿En qué cambió mi gasto?' })).toBeFocused();
  await expect(month).toHaveValue('2026-11');
  await expect(guide.locator('.assistant-spending-result')).toHaveCount(0);
  expect(comparedPeriods()).toEqual(expectedPeriods);
  expect((await (await request.get(scopeUrl)).json()).data).toMatchObject(scope);
  expect(writes).toEqual([]);
});

test('ordinary navigation and invalid return months do not show a return action', async ({ page }) => {
  for (const search of ['', '?spendingMonth=2026-13', '?spendingMonth=2099-01', '?spendingMonth=2026-10&spendingMonth=2026-11']) {
    await page.goto('/settings' + search + '#settings-currency');
    await expect(page.getByRole('heading', { name: 'Divisa de análisis y conversiones' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Volver a comparar gasto' })).toHaveCount(0);
    await page.goto('/assistant' + search);
    await expect(page.getByLabel('Mes a comparar')).toHaveValue('2027-03');
    await expect(page.locator('.assistant-spending-result')).toHaveCount(0);
  }
});

test('checks local spending signals on demand and isolates changed scopes and partial failures', async ({ page }) => {
  await stubSummaries(page);
  const scope = { accountIds: ['synthetic'], label: 'Cuentas sintéticas elegidas' };
  const period = { startDate: '2027-03-01', endDate: '2027-03-12' };
  let mode = 'ok';
  const calls: string[] = [];
  await page.route('**/api/v1/insights/small-expenses?*', route => {
    calls.push(route.request().url());
    return route.fulfill({ json: { accountScope: scope, data: { period, thresholdMajor: 5, truncatedGroupCount: 0,
      groups: [{ accountId: 'synthetic', categoryName: 'Cafetería', currencyCode: 'KWD', occurrenceCount: 3,
        firstDate: period.startDate, lastDate: period.endDate, netObservedAmountMinor: 725, recurrence: {} }] } } });
  });
  await page.route('**/api/v1/intelligence/findings?*', route => {
    calls.push(route.request().url());
    if (mode === 'offline') return route.fulfill({ status: 503 });
    return route.fulfill({ json: { data: { period, accountScope: scope, currency: 'EUR', warnings: [], pagination: { total: 1 },
      findings: [{ type: 'financial-anomaly', reviewStatus: 'new', currency: 'EUR', period,
        accountScope: mode === 'ok' ? scope : { ...scope, accountIds: ['different'] },
        title: 'Posible duplicado sintético', explanation: 'Revisa la fecha', limitations: ['Señal provisional'] }] } } });
  });
  await page.goto('/assistant');
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  await guide.getByRole('button', { name: 'Comparar gasto' }).click();
  const review = guide.getByRole('button', { name: 'Revisar pequeños cargos y anomalías' });
  await expect(review).toBeVisible();
  expect(calls).toEqual([]);
  await review.click();
  const signals = guide.getByRole('region', { name: 'Señales del mes elegido' });
  await expect(signals).toContainText('posible recurrencia');
  await expect(signals).toContainText(/neto observado 0,725\s*KWD/u);
  await signals.getByText('Posible duplicado sintético').click();
  await expect(signals.getByText('Señal provisional')).toBeVisible();
  expect(calls).toHaveLength(2);
  for (const url of calls) expect(url).toContain('startDate=2027-03-01&endDate=2027-03-12');
  for (mode of ['wrong-scope', 'offline']) {
    await review.click();
    await expect(signals).toContainText('No se pudieron verificar las anomalías');
    await expect(signals).toContainText('Cafetería');
    await expect(signals).not.toContainText('Posible duplicado sintético');
  }
  await guide.getByLabel('Mes a comparar').fill('2027-02');
  await expect(signals).toHaveCount(0);
});

test('canceling a pending signal review restores keyboard focus and drops late results', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await stubSummaries(page);
  const { promise: release, resolve } = Promise.withResolvers<void>();
  let started = 0;
  await page.route(/\/api\/v1\/(?:insights\/small-expenses|intelligence\/findings)\?/, async route => {
    started += 1;
    await release;
    await route.fulfill({ status: 503 }).catch(() => undefined);
  });
  await page.goto('/assistant');
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  await guide.getByRole('button', { name: 'Comparar gasto' }).press('Enter');
  const review = guide.getByRole('button', { name: 'Revisar pequeños cargos y anomalías' });
  try {
    await review.press('Enter');
    await expect.poll(() => started).toBe(2);
    await page.keyboard.press('Tab');
    await expect(guide.getByRole('button', { name: 'Cancelar revisión' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(review).toBeFocused();
    await expect(guide.getByRole('region', { name: 'Señales del mes elegido' })).toHaveCount(0);
  } finally {
    resolve();
  }
});

test('explains how to restore a valid comparison month before reading data', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const calls = await stubSummaries(page);
  // Exclude the independently loaded full-month overview.
  const comparisonCalls = () => calls.filter(period => period !== '2027-03-01:2027-03-31');
  await page.goto('/assistant');
  const guide = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  const month = guide.getByLabel('Mes a comparar');
  const compare = guide.getByRole('button', { name: 'Comparar gasto' });
  for (const value of ['', '2027-04']) {
    await month.fill(value);
    await expect(month).toHaveAttribute('aria-invalid', 'true');
    await expect(month).toHaveAccessibleDescription('Elige el mes actual o uno anterior.');
    await expect(compare).toBeDisabled();
    await expect(guide.getByRole('status')).toHaveText('Elige el mes actual o uno anterior.');
  }
  expect(comparisonCalls()).toEqual([]);

  await month.fill('2027-01');
  await expect(month).toHaveAttribute('aria-invalid', 'false');
  await expect(month).toHaveAccessibleDescription('Para los meses cerrados se compara el mes natural completo.');
  await expect(compare).toBeEnabled();
  expect(comparisonCalls()).toEqual([]);
  await compare.press('Enter');
  await expect.poll(() => comparisonCalls().length).toBe(2);
  expect(comparisonCalls().sort()).toEqual(['2026-12-01:2026-12-31', '2027-01-01:2027-01-31']);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
