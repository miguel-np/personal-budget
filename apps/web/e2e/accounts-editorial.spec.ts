import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('account filters keep closed balances visible without changing the saved analysis scope', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const response = await request.get(fixture + '/api/v1/accounts');
  expect(response.ok()).toBe(true);
  const payload = await response.json();
  payload.data.push({ id: 'closed-fixture', name: 'Archivo sintético', closed: true, offBudget: true, currentBalanceMinor: null, classification: null, currencyCode: 'EUR' });
  await page.route('**/api/v1/accounts', (route) => route.fulfill({ json: payload }));
  await page.goto('/accounts');
  const filter = page.getByRole('combobox', { name: 'Mostrar', exact: true });
  await filter.selectOption('closed');
  const closed = page.getByRole('article', { name: 'Archivo sintético' });
  await expect(closed.getByText('Saldo desconocido')).toBeVisible();
  await expect(closed.getByRole('button', { name: /Ver movimientos/ })).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Cuenta sintética', exact: true })).not.toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Buscar cuentas' });
  await search.fill('sin coincidencia');
  await page.getByRole('button', { name: 'Limpiar filtros' }).press('Enter');
  await expect(search).toBeFocused();
  await expect(filter).toHaveValue('all');
  expect((await (await request.get(fixture + '/__test__/state')).json()).accountScope).toEqual({ mode: 'all', accountIds: [] });
});

test('native amounts disclose unavailable conversion and keyboard reaches the scoped analysis controls', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/accounts');
  const nativeAccount = page.getByRole('article', { name: 'Cuenta sintética secundaria' });
  await expect(nativeAccount.getByText(/654,32.*(?:GBP|£)/)).toBeVisible();
  const definition = nativeAccount.locator('.account-ledger-balance > div');
  await expect(definition.locator(':scope > dt')).toHaveText('Saldo actual');
  await expect(definition.locator(':scope > dd').nth(1)).toContainText('No existe tipo de cambio');
  await expect(definition.locator(':scope > :not(dt, dd)')).toHaveCount(0);
  await nativeAccount.getByText('Procedencia y patrimonio', { exact: false }).press('Enter');
  await expect(nativeAccount.getByText('Contribución al patrimonio')).toBeVisible();

  await page.getByRole('link', { name: 'Cambiar cuentas del análisis' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeFocused();
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    const note = definition.locator('dd.account-ledger-conversion small');
    await expect(note).toBeVisible();
    expect(await note.evaluate((element) => {
      const css = getComputedStyle(element);
      return element.scrollWidth <= element.clientWidth && Number.parseFloat(css.fontSize) >= 12;
    })).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

test('a converted balance keeps its conversion note in the same definition', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const response = await request.get(fixture + '/api/v1/accounts');
  expect(response.ok()).toBe(true);
  const payload = await response.json();
  const foreign = payload.data.find((account: { id: string }) => account.id === 'synthetic-account-2');
  expect(foreign).toBeTruthy();
  Object.assign(foreign, { nativeCurrencyCode: 'GBP', displayCurrency: 'EUR', displayBalanceMinor: 75000, balanceConversion: {} });
  await page.route('**/api/v1/accounts', (route) => route.fulfill({ json: payload }));
  await page.goto('/accounts');
  const account = page.getByRole('article', { name: foreign.name, exact: true });
  const definition = account.locator('.account-ledger-balance > div');
  await expect(definition.locator(':scope > dt')).toHaveText('Saldo actual');
  await expect(definition.locator(':scope > dd').first()).toHaveText(/750,00\s*€/);
  await expect(definition.locator(':scope > dd').nth(1)).toHaveText('Convertido a EUR');
  await expect(definition.locator(':scope > :not(dt, dd)')).toHaveCount(0);
  await account.getByText('Procedencia y patrimonio', { exact: false }).press('Enter');
  await expect(account.getByText('Saldo en moneda nativa')).toBeVisible();
  await expect(account.getByText(/654,32.*(?:GBP|£)/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('an excluded open account links to scope without selecting or saving it on mobile', async ({ page, request }) => {
  const preferences = fixture + '/api/v1/preferences/accounts';
  const originalScope = { mode: 'selected', accountIds: ['synthetic-account-1'] };
  const finalScope = { mode: 'selected', accountIds: ['synthetic-account-2'] };
  expect((await request.put(preferences, { data: originalScope })).ok()).toBe(true);
  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const writes: string[] = [];
  page.on('request', (entry) => {
    const { pathname } = new URL(entry.url());
    if (pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(entry.method())) {
      writes.push(entry.method() + ' ' + pathname);
    }
  });

  await page.goto('/accounts');
  const chosen = page.getByRole('article', { name: 'Cuenta sintética secundaria' });
  const previous = page.getByRole('article', { name: 'Cuenta sintética', exact: true });
  const scopeLink = chosen.getByRole('link', { name: 'Cambiar cuentas del análisis para Cuenta sintética secundaria' });
  await expect(previous.getByRole('button', { name: 'Ver movimientos de Cuenta sintética', exact: true })).toBeEnabled();
  await expect(chosen.getByRole('button', { name: /Ver movimientos/ })).toHaveCount(0);
  await expect(scopeLink).toHaveAttribute('href', '#account-scope-heading');
  await scopeLink.press('Enter');
  const heading = page.getByRole('heading', { name: 'Cuentas incluidas', exact: true });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect(page).toHaveURL(/\/accounts#account-scope-heading$/);

  const chooser = page.getByRole('group', { name: 'Cuentas seleccionadas para análisis' });
  const previousCheck = chooser.getByRole('checkbox', { name: 'Cuenta sintética', exact: true });
  const chosenCheck = chooser.getByRole('checkbox', { name: 'Cuenta sintética secundaria', exact: true });
  await expect(previousCheck).toBeChecked();
  await expect(chosenCheck).not.toBeChecked();
  await chosenCheck.press('Space');
  await previousCheck.press('Space');
  await expect(chosenCheck).toBeChecked();
  await expect(previousCheck).not.toBeChecked();
  expect(writes).toEqual([]);
  expect((await (await request.get(fixture + '/__test__/state')).json()).accountScope).toEqual(originalScope);
  await expect(scopeLink).toBeVisible();

  await page.getByRole('button', { name: 'Guardar ámbito' }).press('Enter');
  const movements = chosen.getByRole('button', { name: 'Ver movimientos de Cuenta sintética secundaria' });
  await expect(movements).toBeEnabled();
  await expect(scopeLink).toHaveCount(0);
  expect((await (await request.get(fixture + '/__test__/state')).json()).accountScope).toEqual(finalScope);
  await movements.press('Enter');
  await expect(page).toHaveURL(/\/movements$/);
  await expect(page.getByText('Ingreso sintético')).toBeVisible();
  await expect(page.getByText('Supermercado sintético')).toHaveCount(0);
  expect(writes).toEqual(['PUT /api/v1/preferences/accounts']);
});

for (const previousFilter of ['category', 'uncategorized'] as const) {
  test('account access starts with only its own list filter after ' + previousFilter, async ({ page, request }) => {
    const reset = await request.post(fixture + '/__test__/reset');
    await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
    await page.setViewportSize({ width: 320, height: 900 });
    const queries: URLSearchParams[] = [];
    const writes: string[] = [];
    page.on('request', (entry) => {
      const url = new URL(entry.url());
      if (url.pathname === '/api/v1/transactions') queries.push(url.searchParams);
      if (url.pathname.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method());
    });
    const linkedFilter = previousFilter === 'category' ? '?categoryId=synthetic-food' : '';
    await page.goto('/movements' + linkedFilter);
    const panel = page.getByRole('region', { name: 'Transacciones' });
    const search = panel.getByRole('searchbox', { name: 'Buscar' });
    const more = panel.locator('.movement-filter-details > summary');
    const filters = panel.getByRole('group', { name: 'Filtros de esta lista' });
    const category = filters.getByRole('combobox', { name: 'Categoría', exact: true });
    const uncategorized = filters.getByRole('checkbox', { name: 'Sin categoría' });
    await page.locator('.summary-period-disclosure > summary').press('Enter');
    await page.getByRole('button', { name: 'Año', exact: true }).press('Enter');
    await panel.getByRole('button', { name: 'Importe', exact: true }).press('Enter');
    await expect.poll(() => queries.at(-1)?.get('sortBy')).toBe('amount');
    await more.press('Enter');
    if (previousFilter === 'category') await expect(category).toHaveValue('synthetic-food');
    else await uncategorized.check();
    await search.fill('concepto inexistente');
    await expect.poll(() => queries.at(-1)?.get('search')).toBe('concepto inexistente');
    const previous = queries.at(-1)!;
    expect(previous.get('startDate')).toMatch(/-01-01$/u);
    expect(previous.get('endDate')).toMatch(/-12-31$/u);
    expect(previous.get(previousFilter === 'category' ? 'categoryId' : 'uncategorized')).toBe(previousFilter === 'category' ? 'synthetic-food' : 'true');

    const accounts = page.getByRole('link', { name: 'Cuentas', exact: true });
    const movements = page.getByRole('link', { name: 'Movimientos', exact: true });
    await accounts.press('Enter');
    await movements.press('Enter');
    await expect(search).toHaveValue('concepto inexistente');

    await accounts.press('Enter');
    const account = page.getByRole('article', { name: 'Cuenta sintética', exact: true });
    await account.getByRole('button', { name: 'Ver movimientos de Cuenta sintética', exact: true }).press('Enter');
    await expect(page).toHaveURL('/movements');
    await expect(search).toHaveValue('');
    await expect(more).toContainText('1 activo');
    await expect(panel.getByRole('table', { name: 'Movimientos de la página actual' })).toBeVisible();
    const selected = queries.at(-1)!;
    expect(selected.get('accountId')).toBe('synthetic-account-1');
    for (const key of ['startDate', 'endDate', 'sortBy', 'order']) expect(selected.get(key)).toBe(previous.get(key));
    for (const key of ['categoryId', 'uncategorized', 'search', 'transactionId']) expect(selected.has(key)).toBe(false);
    expect(selected.get('offset')).toBe('0');
    await page.goBack();
    await expect(page.getByRole('article', { name: 'Cuenta sintética', exact: true })).toBeVisible();
    await page.goForward();
    await expect(search).toHaveValue('');
    await expect(panel.getByRole('table', { name: 'Movimientos de la página actual' })).toBeVisible();
    await expect(panel.locator('th[aria-sort]').filter({ hasText: 'Importe' })).toBeVisible();
    const state = (await (await request.get(fixture + '/__test__/state')).json());
    expect(state.accountScope).toEqual({ mode: 'all', accountIds: [] });
    expect(writes).toEqual([]);
  });
}

test('account balances stay usable if the independent period summary fails', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const failure = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/v1/reports/summary' && response.status() === 503);
  await page.route('**/api/v1/reports/summary?*', (route) =>
    route.fulfill({ status: 503, json: { error: { message: 'Informe no disponible.' } } }));
  await page.goto('/accounts');
  await failure;
  const card = page.getByRole('article', { name: 'Cuenta sintética', exact: true });
  await expect(card).toBeVisible();
  await expect(card.getByText('Saldo actual', { exact: true })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Buscar cuentas' })).toBeVisible();
  await expect(page.getByText('Informe no disponible.', { exact: true })).toHaveCount(0);
  const transactions = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/v1/transactions');
  await card.getByRole('button', { name: 'Ver movimientos de Cuenta sintética', exact: true }).press('Enter');
  await expect(page).toHaveURL('/movements');
  expect(new URL((await transactions).url()).searchParams.get('accountId')).toBe('synthetic-account-1');
  await page.getByRole('link', { name: 'Informes', exact: true }).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Informe no disponible.');
});

test('account balances require a successful account read even if the period summary is available', async ({ page }) => {
  await page.route('**/api/v1/accounts', (route) =>
    route.fulfill({ status: 503, json: { error: { message: 'No se pudieron consultar las cuentas.' } } }));
  await page.goto('/accounts');
  await expect(page.getByRole('alert')).toContainText('No se pudieron consultar las cuentas.');
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Buscar cuentas' })).toHaveCount(0);
  await expect(page.getByRole('article', { name: 'Cuenta sintética', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Cuentas incluidas' })).toHaveCount(0);
  await page.unroute('**/api/v1/accounts');
  await page.getByRole('button', { name: 'Reintentar' }).press('Enter');
  await expect(page.getByRole('article', { name: 'Cuenta sintética', exact: true })).toBeVisible();
});

test('currency refresh hides previous balances and account controls until a valid read', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const held = Promise.withResolvers<void>();
  let refreshed = false, writes = 0;
  await page.route('**/api/v1/preferences/currency', (route) => {
    if (route.request().method() === 'PUT') { writes++; refreshed = true; }
    return route.continue();
  });
  await page.route('**/api/v1/accounts', async (route) => {
    if (!refreshed) return route.continue();
    await held.promise;
    return route.fulfill({ status: 503, json: { error: { message: 'No se pudieron consultar las cuentas.' } } });
  });
  await page.goto('/settings');
  const editor = page.locator('.currency-settings');
  await editor.getByLabel('Divisa de análisis (código ISO de 3 letras)', { exact: true }).fill('GBP');
  try {
    await editor.getByRole('button', { name: 'Guardar preferencias', exact: true }).press('Enter');
    await expect.poll(() => refreshed).toBe(true);
    await page.getByRole('link', { name: 'Cuentas', exact: true }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Cuentas', exact: true, level: 1 })).toBeVisible();
    await expect(page.getByRole('searchbox', { name: 'Buscar cuentas' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Cuentas incluidas' })).toHaveCount(0);
  } finally { held.resolve(); }
  await expect(page.getByRole('alert')).toContainText('No se han podido actualizar las cuentas');
  expect(writes).toBe(1);
  await page.unroute('**/api/v1/accounts');
  await page.getByRole('button', { name: 'Reintentar' }).press('Enter');
  await expect(page.getByRole('article', { name: 'Cuenta sintética', exact: true })).toBeVisible();
});
