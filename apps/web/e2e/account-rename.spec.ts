import { expect, test, type Page } from '@playwright/test';

const fixture = process.env.PB_RENAME_TEST_API ?? 'http://127.0.0.1:3000';
const reviewToken = '12345678-1234-4234-8234-123456789abc';
const movementContext = 'c'.repeat(64);
const renamed = 'Cuenta renombrada ficticia';
const baseAccount = { id: 'synthetic-rename-id', name: 'Cuenta original ficticia', closed: false, offBudget: false, nativeCurrencyCode: 'GBP', currencyCode: 'GBP', currentBalanceMinor: 12550, displayBalanceMinor: 12550, displayCurrency: 'EUR' };
async function renameFixture(page: Page, options: { closed?: boolean; nativeNull?: boolean; uncertain?: boolean; wrongReceipt?: boolean; wrongReadback?: boolean; wrongPreview?: boolean; createdFirst?: boolean } = {}) {
  const account = { ...baseAccount, closed: Boolean(options.closed), offBudget: Boolean(options.closed), nativeCurrencyCode: options.nativeNull ? null : 'GBP', currencyCode: options.nativeNull ? 'EUR' : 'GBP' };
  const other = { ...baseAccount, id: 'synthetic-other-id', name: 'Otra cuenta ficticia' };
  let accounts = options.createdFirst ? [other] : [account, other];
  const calls: { path: string; body: unknown }[] = [];
  const body = { accountId: account.id, name: renamed, expectedMovementContext: movementContext };
  const details = { id: account.id, previousName: account.name, name: renamed, closed: account.closed, offBudget: account.offBudget, currencyCode: account.nativeCurrencyCode };
  let reads = 0;
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.fallback() : route.abort());
  await page.route('**/api/v1/accounts', route => {
    if (route.request().method() === 'GET') { reads++; return route.fulfill({ json: { data: accounts } }); }
    if (!options.createdFirst) throw new Error('No crear cuentas');
    const input = route.request().postDataJSON(); accounts = [account, other];
    return route.fulfill({ status: 201, json: { data: { id: account.id, name: account.name, closed: false, offBudget: false, openingBalanceMinor: input.openingBalanceMinor, openingDate: input.openingDate, currency: 'EUR' } } });
  });
  if (options.createdFirst) await page.route('**/api/v1/accounts/preview', route => {
    const input = route.request().postDataJSON(); return route.fulfill({ json: { data: { name: account.name, offBudget: false, openingBalanceMinor: input.openingBalanceMinor, openingDate: input.openingDate, currency: 'EUR', reviewToken } } });
  });
  await page.route('**/api/v1/preferences/accounts', route => { if (route.request().method() !== 'GET') throw new Error('No modificar el ámbito'); return route.fulfill({ json: { data: { mode: options.createdFirst ? 'all' : 'selected', accountIds: options.createdFirst ? [] : [other.id], activeAccountIds: options.createdFirst ? accounts.map(item => item.id) : [other.id], label: 'Ámbito ficticio' } } }); });
  await page.route('**/api/v1/accounts/rename/preview', route => {
    calls.push({ path: 'preview', body: route.request().postDataJSON() }); return route.fulfill({ json: { data: { ...details, reviewToken, ...(options.wrongPreview ? { currencyCode: 'EUR' } : {}) } } });
  });
  await page.route('**/api/v1/accounts/rename', route => {
    calls.push({ path: 'commit', body: route.request().postDataJSON() }); accounts = [{ ...account, name: renamed, nativeCurrencyCode: options.wrongReadback ? 'USD' : account.nativeCurrencyCode }, other];
    return route.fulfill(options.uncertain ? { status: 502, json: { error: { code: 'ACCOUNT_RENAME_UNCERTAIN' } } } : { json: { data: { ...details, ...(options.wrongReceipt ? { currencyCode: 'EUR' } : {}) } } });
  });
  return { calls, body, reads: () => reads };
}
const open = async (page: Page) => { await page.goto('/accounts'); await page.getByRole('button', { name: 'Cambiar nombre de ' + baseAccount.name }).press('Enter'); return page.getByRole('region', { name: 'Cambiar nombre de ' + baseAccount.name }); };

for (const [width, theme] of [[320, 'dark'], [320, 'light'], [768, 'dark'], [768, 'light'], [1280, 'dark'], [1280, 'light']] as const) {
  test(`rename requires explicit review and keeps account identity at ${width} ${theme}`, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset'); await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const data = await renameFixture(page, { closed: width !== 320, nativeNull: width !== 320 });
    const section = await open(page); await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const name = section.getByRole('textbox', { name: 'Nuevo nombre' }); await expect(name).toBeFocused(); await expect(name).toHaveValue(baseAccount.name); await name.fill(renamed);
    await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter'); await expect(section.getByRole('heading', { name: 'Revisar cambio de nombre' })).toBeFocused();
    expect(data.calls).toEqual([{ path: 'preview', body: data.body }]);
    const confirm = section.getByRole('button', { name: 'Confirmar cambio de nombre' }); expect((await confirm.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await confirm.press('Enter'); await expect(section.getByText('Nombre actualizado: ' + renamed)).toBeFocused();
    await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible();
    expect(data.calls).toEqual([{ path: 'preview', body: data.body }, { path: 'commit', body: { ...data.body, reviewToken, confirmed: true } }]);
    expect(data.reads()).toBeGreaterThan(2); expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const row = page.getByRole('article', { name: renamed }); await expect(row.getByText(width === 320 ? 'Abierta · Dentro del presupuesto' : 'Cerrada · Fuera de presupuesto')).toBeVisible();
  });
}

test('renaming under a filter keeps the search and account creation draft, without reselecting', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await renameFixture(page, { closed: true, nativeNull: true }); await page.goto('/accounts');
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).press('Enter');
  const creation = page.getByRole('textbox', { name: 'Nombre de la cuenta' }); await creation.fill('Borrador sin guardar');
  const search = page.getByRole('searchbox', { name: 'Buscar cuentas' }); await search.fill('original');
  await page.getByRole('combobox', { name: 'Mostrar' }).selectOption('closed');
  await page.getByRole('button', { name: 'Cambiar nombre de ' + baseAccount.name }).press('Enter');
  const section = page.getByRole('region', { name: 'Cambiar nombre de ' + baseAccount.name });
  await section.getByRole('textbox', { name: 'Nuevo nombre' }).fill(renamed); await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByRole('heading', { name: 'Revisar cambio de nombre' })).toBeVisible(); await section.getByRole('button', { name: 'Confirmar cambio de nombre' }).press('Enter');
  await expect(section.getByText('Nombre actualizado: ' + renamed)).toBeVisible();
  await expect(search).toHaveValue('original'); await expect(page.getByRole('combobox', { name: 'Mostrar' })).toHaveValue('closed'); await expect(creation).toHaveValue('Borrador sin guardar');
  await expect(page.getByRole('article', { name: renamed })).toHaveCount(0); expect(data.calls).toHaveLength(2);
});

for (const scenario of ['uncertain', 'wrongReceipt', 'wrongReadback'] as const) {
  test(`uncertain account rename does not replay: ${scenario}`, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset'); const data = await renameFixture(page, { [scenario]: true }); const section = await open(page);
    await section.getByRole('textbox', { name: 'Nuevo nombre' }).fill(renamed); await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
    await expect(section.getByRole('heading', { name: 'Revisar cambio de nombre' })).toBeVisible(); await section.getByRole('button', { name: 'Confirmar cambio de nombre' }).press('Enter');
    await expect(section.getByText(/No se ha podido comprobar el cambio/)).toBeVisible(); await expect(section.getByRole('button', { name: 'Confirmar cambio de nombre' })).toHaveCount(0);
    await section.getByRole('button', { name: 'Comprobar listado' }).press('Enter'); await expect(section.getByText(/sin repetir/)).toBeVisible(); expect(data.calls).toHaveLength(2);
  });
}

test('raw name control characters and stale budget block writes', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await renameFixture(page); const section = await open(page);
  const name = section.getByRole('textbox', { name: 'Nuevo nombre' }); await name.fill('Nombre\t'); await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByText(/nombre válido/)).toBeVisible(); expect(data.calls).toHaveLength(0);
  await name.fill(renamed); await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter'); await expect(section.getByRole('heading', { name: 'Revisar cambio de nombre' })).toBeVisible();
  await page.route('**/api/v1/budgets', route => route.fulfill({ json: { data: [{ key: 'b'.repeat(64), active: true }], movementContext: 'd'.repeat(64) } }));
  await section.getByRole('button', { name: 'Confirmar cambio de nombre' }).press('Enter'); await expect(section.getByText(/No se ha enviado el cambio/)).toBeVisible(); expect(data.calls).toHaveLength(1);
  await expect(name).toHaveValue(renamed);
});


test('native currency mismatch in preview stops before confirmation', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await renameFixture(page, { nativeNull: true, wrongPreview: true }); const section = await open(page);
  await section.getByRole('textbox', { name: 'Nuevo nombre' }).fill(renamed); await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByText(/No se pudo verificar la revisión/)).toBeVisible(); await expect(section.getByRole('button', { name: 'Confirmar cambio de nombre' })).toHaveCount(0);
  expect(data.calls).toHaveLength(1);
});

test('while rename review is pending the creation action is unavailable', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await renameFixture(page); const section = await open(page);
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void; const pending = new Promise<void>(resolve => { started = resolve; });
  await page.route('**/api/v1/accounts/rename/preview', async route => { started(); await gate; return route.fallback(); });
  await section.getByRole('textbox', { name: 'Nuevo nombre' }).fill(renamed); await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  try { await pending; await expect(page.getByRole('button', { name: 'Crear cuenta', exact: true })).toBeDisabled(); } finally { release(); }
  await expect(section.getByRole('heading', { name: 'Revisar cambio de nombre' })).toBeVisible(); await expect(page.getByRole('button', { name: 'Crear cuenta', exact: true })).toBeEnabled(); expect(data.calls).toHaveLength(1);
});

test('a verified rename removes the stale import shortcut for a just-created account', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await renameFixture(page, { nativeNull: true, createdFirst: true }); await page.goto('/accounts');
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).press('Enter');
  await page.getByRole('textbox', { name: 'Nombre de la cuenta' }).fill(baseAccount.name); await page.getByRole('textbox', { name: /Saldo inicial/ }).fill('0'); await page.getByLabel('Fecha del saldo inicial').fill('2025-01-01');
  await page.getByRole('button', { name: 'Revisar nueva cuenta' }).press('Enter'); await expect(page.getByRole('heading', { name: 'Revisar la cuenta nueva' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar y crear cuenta' }).press('Enter'); await expect(page.getByRole('link', { name: 'Importar un extracto' })).toBeVisible();
  await page.getByRole('button', { name: 'Cambiar nombre de ' + baseAccount.name }).press('Enter'); const section = page.getByRole('region', { name: 'Cambiar nombre de ' + baseAccount.name });
  await section.getByRole('textbox', { name: 'Nuevo nombre' }).fill(renamed); await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter'); await expect(section.getByRole('heading', { name: 'Revisar cambio de nombre' })).toBeVisible();
  await section.getByRole('button', { name: 'Confirmar cambio de nombre' }).press('Enter'); await expect(section.getByText('Nombre actualizado: ' + renamed)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Importar un extracto' })).toHaveCount(0); await expect(page.getByText('La cuenta figura ahora como ' + renamed + '. Consulta el listado actualizado antes de importar.')).toBeVisible(); expect(data.calls).toHaveLength(2);
});

test('uncertain rename invalidates the created-account import shortcut until a confirmed listing', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  const data = await renameFixture(page, { nativeNull: true, createdFirst: true, uncertain: true });
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).press('Enter');
  await page.getByRole('textbox', { name: 'Nombre de la cuenta' }).fill(baseAccount.name);
  await page.getByRole('textbox', { name: /Saldo inicial/ }).fill('0');
  await page.getByLabel('Fecha del saldo inicial').fill('2025-01-01');
  await page.getByRole('button', { name: 'Revisar nueva cuenta' }).press('Enter');
  await page.getByRole('button', { name: 'Confirmar y crear cuenta' }).press('Enter');
  const shortcut = page.getByRole('link', { name: 'Importar un extracto' });
  await expect(shortcut).toBeVisible();
  await page.getByRole('button', { name: 'Cambiar nombre de ' + baseAccount.name }).press('Enter');
  const section = page.getByRole('region', { name: 'Cambiar nombre de ' + baseAccount.name });
  await section.getByRole('textbox', { name: 'Nuevo nombre' }).fill(renamed);
  await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByRole('heading', { name: 'Revisar cambio de nombre' })).toBeVisible();
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pending = new Promise<void>(resolve => { started = resolve; });
  await page.route('**/api/v1/accounts/rename', async route => { started(); await gate; return route.fallback(); });
  await section.getByRole('button', { name: 'Confirmar cambio de nombre' }).press('Enter');
  try { await pending; await expect(shortcut).toHaveCount(0); } finally { release(); }
  await expect(section.getByText(/No se ha podido comprobar el cambio/)).toBeVisible();
  await expect(shortcut).toHaveCount(0);
  await section.getByRole('button', { name: 'Cerrar cambio de nombre' }).press('Enter');
  await expect(shortcut).toHaveCount(0);
  await page.getByRole('button', { name: 'Comprobar listado de cuentas' }).press('Enter');
  await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible();
  await expect(shortcut).toHaveCount(0);
  expect(data.calls).toHaveLength(2);
});
