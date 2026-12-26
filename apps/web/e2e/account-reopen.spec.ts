import { expect, test, type Page } from '@playwright/test';

const fixture = process.env.PB_REOPEN_TEST_API ?? 'http://127.0.0.1:3000';
const reviewToken = '12345678-1234-4234-8234-123456789abc';
const context = 'c'.repeat(64);
const closed = { id: 'synthetic-closed', name: 'Cuenta cerrada ficticia', closed: true, offBudget: true, nativeCurrencyCode: null, currencyCode: 'EUR', displayCurrency: 'EUR', currentBalanceMinor: 12550, displayBalanceMinor: 12550 };
const other = { ...closed, id: 'synthetic-other', name: 'Otra cuenta ficticia', closed: false, offBudget: false, nativeCurrencyCode: 'EUR' };
type Scope = { mode: 'all' | 'selected'; accountIds: string[] };
type Scenario = { scope: Scope; uncertain?: boolean; wrongReceipt?: boolean; wrongReadback?: boolean; changedScope?: boolean; wrongPreview?: boolean };
const allScope: Scope = { mode: 'all', accountIds: [] };
const excludedScope: Scope = { mode: 'selected', accountIds: [other.id] };
const selectedScope: Scope = { mode: 'selected', accountIds: [closed.id, other.id] };
async function reopenFixture(page: Page, scenario: Scenario) {
  let accounts = [closed, other];
  let scope = scenario.scope;
  const body = { accountId: closed.id, expectedMovementContext: context };
  const details = { id: closed.id, name: closed.name, closed: true, offBudget: closed.offBudget, currencyCode: closed.nativeCurrencyCode, scope, includedAfterReopen: scope.mode === 'all' || scope.accountIds.includes(closed.id) };
  const calls: { path: string; body: unknown }[] = [];
  let reads = 0;
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.fallback() : route.abort());
  await page.route('**/api/v1/accounts', route => { if (route.request().method() !== 'GET') throw new Error('No cambiar cuentas por otro endpoint'); reads++; return route.fulfill({ json: { data: accounts } }); });
  await page.route('**/api/v1/preferences/accounts', route => {
    if (route.request().method() !== 'GET') throw new Error('No modificar selección');
    const open = accounts.filter(account => !account.closed).map(account => account.id);
    const invalid = scope.mode === 'selected' && scope.accountIds.some(id => !open.includes(id));
    const activeAccountIds = invalid ? [] : scope.mode === 'all' ? open : scope.accountIds;
    return route.fulfill({ json: { data: { ...scope, activeAccountIds, label: 'Ámbito ficticio', ...(invalid ? { warning: 'Selección pendiente' } : {}) } } });
  });
  await page.route('**/api/v1/accounts/reopen/preview', route => { calls.push({ path: 'preview', body: route.request().postDataJSON() }); return route.fulfill({ json: { data: { ...details, reviewToken, ...(scenario.wrongPreview ? { includedAfterReopen: !details.includedAfterReopen } : {}) } } }); });
  await page.route('**/api/v1/accounts/reopen', route => {
    calls.push({ path: 'commit', body: route.request().postDataJSON() }); accounts = [{ ...closed, closed: Boolean(scenario.wrongReadback) }, other];
    if (scenario.changedScope) scope = allScope;
    return route.fulfill(scenario.uncertain ? { status: 502, json: { error: { code: 'ACCOUNT_REOPEN_UNCERTAIN' } } } : { json: { data: { ...details, closed: false, ...(scenario.wrongReceipt ? { currencyCode: 'EUR' } : {}) } } });
  });
  return { calls, body, reads: () => reads };
}
const open = async (page: Page) => { await page.goto('/accounts'); await page.getByRole('button', { name: 'Reabrir ' + closed.name }).press('Enter'); return page.getByRole('region', { name: 'Reabrir ' + closed.name }); };
async function review(section: ReturnType<Page['getByRole']>) {
  await section.getByRole('button', { name: 'Revisar reapertura' }).press('Enter'); await expect(section.getByRole('heading', { name: 'Revisar reapertura' })).toBeFocused();
}
for (const [width, theme, scope] of [[320, 'dark', allScope], [320, 'light', excludedScope], [768, 'dark', selectedScope], [768, 'light', allScope], [1280, 'dark', excludedScope], [1280, 'light', selectedScope]] as const) {
  test(`reopen explicitly confirms account and reviewed scope at ${width} ${theme}`, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset'); await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const data = await reopenFixture(page, { scope }); const section = await open(page); await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(section.getByRole('button', { name: 'Revisar reapertura' })).toBeFocused();
    await expect(section.getByText(/No vuelve a conectar el banco/)).toBeVisible(); expect(data.calls).toHaveLength(0);
    await expect(page.getByRole('button', { name: 'Reabrir ' + other.name })).toHaveCount(0);
    await review(section); expect(data.calls).toEqual([{ path: 'preview', body: data.body }]);
    await expect(section.getByText('No registrada', { exact: true })).toBeVisible();
    const included = scope.mode === 'all' || scope.accountIds.includes(closed.id);
    await expect(section.getByText(included ? /La selección guardada incluye esta cuenta/ : /La cuenta seguirá fuera del análisis/)).toBeVisible();
    const confirm = section.getByRole('button', { name: 'Confirmar reapertura' }); expect((await confirm.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await confirm.press('Enter'); await expect(section.getByText('Cuenta reabierta: ' + closed.name)).toBeFocused();
    await expect(section.getByText(included ? /La cuenta está incluida en el análisis/ : /La cuenta está fuera del análisis/)).toBeVisible();
    expect(data.calls).toEqual([{ path: 'preview', body: data.body }, { path: 'commit', body: { ...data.body, reviewToken, confirmed: true } }]); expect(data.reads()).toBeGreaterThan(2);
    await expect(page.getByRole('article', { name: closed.name }).getByText('Abierta · Fuera de presupuesto')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('closed filter, search, idle creation and another account rename draft survive reopening', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await reopenFixture(page, { scope: excludedScope }); await page.goto('/accounts');
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).press('Enter'); const creation = page.getByRole('textbox', { name: 'Nombre de la cuenta' }); await creation.fill('Borrador de creación');
  await page.getByRole('button', { name: 'Cambiar nombre de ' + other.name }).press('Enter'); const rename = page.getByRole('region', { name: 'Cambiar nombre de ' + other.name }); await rename.getByRole('textbox', { name: 'Nuevo nombre' }).fill('Borrador de nombre');
  const search = page.getByRole('region', { name: 'Listado de cuentas' }).getByRole('searchbox', { name: 'Buscar cuentas' }); await search.fill('cerrada'); await page.getByRole('combobox', { name: 'Mostrar' }).selectOption('closed');
  await page.getByRole('button', { name: 'Reabrir ' + closed.name }).press('Enter'); const section = page.getByRole('region', { name: 'Reabrir ' + closed.name }); await review(section);
  await section.getByRole('button', { name: 'Confirmar reapertura' }).press('Enter'); await expect(section.getByText('Cuenta reabierta: ' + closed.name)).toBeVisible();
  await expect(search).toHaveValue('cerrada'); await expect(page.getByRole('combobox', { name: 'Mostrar' })).toHaveValue('closed'); await expect(page.getByRole('article', { name: closed.name })).toHaveCount(0);
  await expect(creation).toHaveValue('Borrador de creación'); await expect(rename.getByRole('textbox', { name: 'Nuevo nombre' })).toHaveValue('Borrador de nombre'); expect(data.calls).toHaveLength(2);
});

for (const scenario of ['uncertain', 'wrongReceipt', 'wrongReadback'] as const) {
  test(`uncertain reopen does not repeat commit: ${scenario}`, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset'); const data = await reopenFixture(page, { scope: allScope, [scenario]: true }); const section = await open(page); await review(section);
    await section.getByRole('button', { name: 'Confirmar reapertura' }).press('Enter'); await expect(section.getByText(/No se ha podido comprobar la reapertura/)).toBeVisible(); await expect(section.getByRole('button', { name: 'Confirmar reapertura' })).toHaveCount(0);
    await section.getByRole('button', { name: 'Comprobar listado' }).press('Enter'); await expect(section.getByText(/sin repetir/)).toBeVisible(); expect(data.calls).toHaveLength(2);
  });
}

test('scope changed after review blocks commit without changing preferences', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await reopenFixture(page, { scope: selectedScope }); const section = await open(page); await review(section);
  await page.route('**/api/v1/preferences/accounts', route => { if (route.request().method() !== 'GET') throw new Error('No scope writes'); return route.fulfill({ json: { data: { ...excludedScope, activeAccountIds: [other.id] } } }); });
  await section.getByRole('button', { name: 'Confirmar reapertura' }).press('Enter'); await expect(section.getByText(/No se ha enviado la reapertura/)).toBeVisible(); expect(data.calls).toHaveLength(1);
});

test('readback reports separately if scope changed after commit', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await reopenFixture(page, { scope: excludedScope, changedScope: true }); const section = await open(page); await review(section);
  await section.getByRole('button', { name: 'Confirmar reapertura' }).press('Enter'); await expect(section.getByText('Cuenta reabierta: ' + closed.name)).toBeVisible();
  await expect(section.getByText(/La selección del análisis ha cambiado desde la revisión/)).toBeVisible(); expect(data.calls).toHaveLength(2);
});

test('other invalid selected account prevents an inclusion claim after reopening', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await reopenFixture(page, { scope: { mode: 'selected', accountIds: [closed.id, 'missing-account'] } }); const section = await open(page); await review(section);
  await section.getByRole('button', { name: 'Confirmar reapertura' }).press('Enter'); await expect(section.getByText('Cuenta reabierta: ' + closed.name)).toBeVisible();
  await expect(section.getByText(/No se ha podido comprobar la inclusión/)).toBeVisible(); expect(data.calls).toHaveLength(2);
});

test('changed active budget blocks reviewed reopen', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await reopenFixture(page, { scope: allScope }); const section = await open(page); await review(section);
  await page.route('**/api/v1/budgets', route => route.fulfill({ json: { data: [{ key: 'b'.repeat(64), active: true }], movementContext: 'd'.repeat(64) } }));
  await section.getByRole('button', { name: 'Confirmar reapertura' }).press('Enter'); await expect(section.getByText(/No se ha enviado la reapertura/)).toBeVisible(); expect(data.calls).toHaveLength(1);
});


test('raw scope order change is conservatively rejected even when the IDs match', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await reopenFixture(page, { scope: selectedScope }); const section = await open(page); await review(section);
  await page.route('**/api/v1/preferences/accounts', route => route.fulfill({ json: { data: { mode: 'selected', accountIds: [other.id, closed.id], activeAccountIds: [], warning: 'Selección pendiente' } } }));
  await section.getByRole('button', { name: 'Confirmar reapertura' }).press('Enter'); await expect(section.getByText(/No se ha enviado la reapertura/)).toBeVisible(); expect(data.calls).toHaveLength(1);
});

test('a preview with incorrect inclusion effect cannot be confirmed', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await reopenFixture(page, { scope: excludedScope, wrongPreview: true }); const section = await open(page);
  await section.getByRole('button', { name: 'Revisar reapertura' }).press('Enter'); await expect(section.getByText(/No se pudo verificar la revisión/)).toBeVisible();
  await expect(section.getByRole('button', { name: 'Confirmar reapertura' })).toHaveCount(0); expect(data.calls).toHaveLength(1);
});

test('a newly open account is checked without sending a reopen preview', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await reopenFixture(page, { scope: allScope }); const section = await open(page);
  await page.route('**/api/v1/accounts', route => route.fulfill({ json: { data: [{ ...closed, closed: false }, other] } }));
  await section.getByRole('button', { name: 'Revisar reapertura' }).press('Enter'); await expect(section.getByText(/La cuenta ya no coincide/)).toBeVisible(); expect(data.calls).toHaveLength(0);
  await section.getByRole('button', { name: 'Comprobar listado' }).press('Enter'); await expect(section.getByText(/La cuenta figura abierta en el listado actual/)).toBeVisible(); expect(data.calls).toHaveLength(0);
});

test('creation and rename controls cannot write while reopen review is pending', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await reopenFixture(page, { scope: allScope }); const section = await open(page);
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let started!: () => void; const pending = new Promise<void>(resolve => { started = resolve; });
  await page.route('**/api/v1/accounts/reopen/preview', async route => { started(); await gate; return route.fallback(); });
  await section.getByRole('button', { name: 'Revisar reapertura' }).press('Enter');
  try { await pending; await expect(page.getByRole('button', { name: 'Crear cuenta', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: 'Cambiar nombre de ' + other.name })).toBeDisabled(); } finally { release(); }
  await expect(section.getByRole('heading', { name: 'Revisar reapertura' })).toBeVisible(); await expect(page.getByRole('button', { name: 'Crear cuenta', exact: true })).toBeEnabled(); expect(data.calls).toHaveLength(1);
});
