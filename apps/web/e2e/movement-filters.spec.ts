import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

test('movement filters disclose a linked category and reset just the list filters', async ({ page, request }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const transactions: URLSearchParams[] = [];
  const nonReads: string[] = [];
  const external: string[] = [];
  page.on('request', (entry) => {
    const url = new URL(entry.url());
    if (url.pathname === '/api/v1/transactions') transactions.push(url.searchParams);
    if (url.pathname.startsWith('/api/') && entry.method() !== 'GET') nonReads.push(entry.method());
    if (url.origin !== 'http://127.0.0.1:4173') external.push(url.origin);
  });
  const last = () => transactions.at(-1)!;
  await page.goto('/movements?categoryId=synthetic-food');
  const panel = page.getByRole('region', { name: 'Transacciones' });
  const search = panel.getByRole('searchbox', { name: 'Buscar' });
  const toggle = panel.locator('.movement-filter-details > summary');
  const group = panel.getByRole('group', { name: 'Filtros de esta lista' });
  const account = group.getByRole('combobox', { name: 'Cuenta', exact: true });
  const category = group.getByRole('combobox', { name: 'Categoría', exact: true });
  const uncategorized = group.getByRole('checkbox', { name: 'Sin categoría' });
  const clear = panel.getByRole('button', { name: 'Quitar filtros de esta lista' });
  const rows = panel.getByRole('table', { name: 'Movimientos de la página actual' });
  await expect(rows).toBeVisible();
  expect(last().get('categoryId')).toBe('synthetic-food');
  await expect(search).toBeVisible();
  await expect(toggle).toContainText('1 activo');
  await expect(group).toHaveCount(0);
  const initialReads = transactions.length;
  await search.focus();
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(toggle).toBeFocused();
  await expect(group).toBeVisible();
  await expect(category).toHaveValue('synthetic-food');
  await page.keyboard.press('Tab');
  await expect(account).toBeFocused();
  expect(transactions.length).toBe(initialReads);

  await search.fill('Supermercado');
  await account.selectOption('synthetic-account-1');
  await expect.poll(() => last().get('accountId')).toBe('synthetic-account-1');
  await expect(toggle).toContainText('2 activos');
  await uncategorized.check();
  await expect.poll(() => last().get('uncategorized')).toBe('true');
  await expect(category).toHaveValue('all');
  expect(last().has('categoryId')).toBe(false);
  await toggle.press('Enter');
  await expect(group).toHaveCount(0);
  await expect(toggle).toContainText('2 activos');
  await toggle.press('Enter');

  const before = transactions.length;
  const previous = last();
  await clear.press('Enter');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveText('Más filtros');
  await expect(clear).toHaveCount(0);
  await expect(rows).toBeVisible();
  expect(transactions.length - before).toBe(1);
  expect(last().has('accountId')).toBe(false);
  expect(last().has('categoryId')).toBe(false);
  expect(last().has('uncategorized')).toBe(false);
  for (const key of ['startDate', 'endDate', 'search']) expect(last().get(key)).toBe(previous.get(key));
  expect(last().get('offset')).toBe('0');
  await expect(search).toHaveValue('Supermercado');
  await expect(group).toBeVisible();
  await expect(account).toHaveValue('all');
  await expect(category).toHaveValue('all');
  await expect(uncategorized).not.toBeChecked();

  for (const [width, colorScheme] of [[320, 'dark'], [390, 'light'], [1360, 'dark']] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    expect((await toggle.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await panel.getByRole('link', { name: 'Elegir qué cuentas se analizan' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas', exact: true })).toBeFocused();
  expect(nonReads).toEqual([]);
  expect(external).toEqual([]);
  expect((await (await request.get(fixture + '/__test__/state')).json()).accountScope).toEqual({ mode: 'all', accountIds: [] });
});

test('opening and closing more filters does not discard an open entry draft', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.setViewportSize({ width: 320, height: 667 });
  await page.goto('/movements');
  const panel = page.getByRole('region', { name: 'Transacciones' });
  const register = panel.getByRole('button', { name: 'Añadir un movimiento' });
  await register.press('Enter');
  const draft = panel.getByRole('textbox', { name: 'Concepto', exact: true });
  await draft.fill('Compra anotada sin guardar');
  const toggle = panel.getByText('Más filtros', { exact: true });
  await toggle.press('Enter');
  await expect(draft).toHaveValue('Compra anotada sin guardar');
  await toggle.press('Space');
  await expect(draft).toHaveValue('Compra anotada sin guardar');
  expect((await (await request.get(fixture + '/__test__/state')).json()).transactionWrites).toBe(0);
});

test('an unavailable linked category stays visibly applied until explicitly removed', async ({ page, request }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
  const missing = 'category-no-longer-in-catalog';
  const categories: Array<string | null> = [];
  page.on('request', (entry) => {
    const url = new URL(entry.url());
    if (url.pathname === '/api/v1/transactions') categories.push(url.searchParams.get('categoryId'));
  });
  await page.goto('/movements?categoryId=' + missing);
  const panel = page.getByRole('region', { name: 'Transacciones' });
  const toggle = panel.locator('.movement-filter-details > summary');
  await expect(toggle).toContainText('1 activo');
  await expect(panel.getByText('No se han encontrado movimientos', { exact: true })).toBeVisible();
  expect(categories.at(-1)).toBe(missing);
  const before = categories.length;
  await toggle.press('Enter');
  const select = panel.getByRole('combobox', { name: 'Categoría', exact: true });
  const selected = select.locator('option:checked');
  await expect(selected).toHaveText('Categoría no disponible');
  await expect(selected).toBeDisabled();
  await expect(panel).not.toContainText(missing);
  expect(categories.length).toBe(before);
  await panel.getByRole('button', { name: 'Quitar filtros de esta lista' }).press('Enter');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveText('Más filtros');
  await expect(select).toHaveValue('all');
  await expect(panel.getByRole('table', { name: 'Movimientos de la página actual' })).toBeVisible();
  expect(categories.slice(before)).toEqual([null]);
});

test('a filtered account that disappears on a local refresh is shown as unavailable', async ({ page, request }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
  const missing = 'synthetic-account-1';
  let accountClosed = false;
  await page.route('**/api/v1/preferences/currency', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    accountClosed = true;
    return route.fulfill({ json: { data: { ...route.request().postDataJSON(), budgetCurrency: 'EUR' } } });
  });
  await page.route('**/api/v1/accounts', async (route) => {
    if (!accountClosed) return route.continue();
    const response = await route.fetch();
    const payload = await response.json() as { data: Array<{ id: string; closed: boolean }> };
    return route.fulfill({ response, json: {
      ...payload, data: payload.data.map((account) => account.id === missing ? { ...account, closed: true } : account),
    } });
  });
  const accounts: Array<string | null> = [];
  page.on('request', (entry) => {
    const url = new URL(entry.url());
    if (url.pathname === '/api/v1/transactions') accounts.push(url.searchParams.get('accountId'));
  });

  await page.goto('/movements');
  const panel = page.getByRole('region', { name: 'Transacciones' });
  const toggle = panel.locator('.movement-filter-details > summary');
  const select = panel.getByRole('combobox', { name: 'Cuenta', exact: true });
  const nav = page.getByRole('navigation', { name: 'Secciones de la aplicación' });
  await toggle.press('Enter');
  await select.selectOption(missing);
  await expect.poll(() => accounts.at(-1)).toBe(missing);
  await nav.getByRole('link', { name: 'Configuración' }).click();
  const preferences = page.getByRole('group', { name: 'Preferencias de divisa' });
  await preferences.getByLabel('Divisa de análisis (código ISO de 3 letras)').fill('GBP');
  await preferences.getByRole('button', { name: 'Guardar preferencias', exact: true }).press('Enter');
  await expect(page.getByText('Preferencias monetarias guardadas localmente.', { exact: true })).toBeVisible();
  await nav.getByRole('link', { name: 'Movimientos', exact: true }).click();

  await expect(toggle).toContainText('1 activo');
  await expect.poll(() => accounts.at(-1)).toBe(missing);
  await toggle.press('Enter');
  await expect(select.locator('option:checked')).toHaveText('Cuenta no disponible');
  await expect(select.locator('option:checked')).toBeDisabled();
  const before = accounts.length;
  await panel.getByRole('button', { name: 'Quitar filtros de esta lista' }).press('Enter');
  await expect(toggle).toBeFocused();
  await expect(select).toHaveValue('all');
  await expect.poll(() => accounts.slice(before)).toEqual([null]);
});
