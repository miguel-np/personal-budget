import { expect, test, type Page } from '@playwright/test';

const fixture = process.env.PB_ACCOUNT_TEST_API ?? 'http://127.0.0.1:3000';
const context = 'c'.repeat(64);
const reviewToken = '12345678-1234-4234-8234-123456789abc';
const date = '2025-01-01';
const details = { name: 'Mi banco ficticio', offBudget: false, openingBalanceMinor: -12550, openingDate: date, expectedMovementContext: context };
async function setup(page: Page, empty: boolean, selected: boolean, uncertain = false, partial = false, readback: { account?: Record<string, unknown>; omitActive?: boolean } = {}) {
  const account = { id: 'existing', name: 'Cuenta existente', closed: false, offBudget: false, currencyCode: 'EUR', displayBalanceMinor: 0, currentBalanceMinor: 0 };
  const created = { ...account, id: 'new-account', name: details.name, currentBalanceMinor: details.openingBalanceMinor, ...readback.account };
  let accounts = empty ? [] : [account];
  const calls: { path: string; body: unknown }[] = [];
  await page.route('**/*', route => {
    if (new URL(route.request().url()).hostname === '127.0.0.1') return route.fallback();
    calls.push({ path: 'external', body: route.request().url() });
    return route.abort();
  });
  await page.route('**/api/v1/accounts', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { data: accounts } });
    calls.push({ path: 'commit', body: route.request().postDataJSON() });
    accounts = [...accounts, created];
    await route.fulfill(uncertain ? { status: 503, json: {} } : { status: partial ? 409 : 201, json: { ...(partial ? { error: { code: 'ACCOUNT_CREATED_NEEDS_CURRENCY' } } : {}), data: { id: created.id, name: details.name, offBudget: false, openingBalanceMinor: details.openingBalanceMinor, openingDate: date, currency: 'EUR' } } });
  });
  await page.route('**/api/v1/accounts/preview', async route => {
    calls.push({ path: 'preview', body: route.request().postDataJSON() });
    await route.fulfill({ json: { data: { name: details.name, offBudget: details.offBudget, openingBalanceMinor: details.openingBalanceMinor, openingDate: details.openingDate, currency: 'EUR', reviewToken } } });
  });
  await page.route('**/api/v1/preferences/accounts', async route => {
    if (route.request().method() !== 'GET') throw new Error('No cambiar preferencias de cuentas');
    await route.fulfill({ json: { data: { mode: selected ? 'selected' : 'all', accountIds: selected ? ['existing'] : [], activeAccountIds: selected ? ['existing'] : accounts.filter(item => !readback.omitActive || item.id !== created.id).map(item => item.id), label: 'Ámbito sintético' } } });
  });
  await page.route('**/api/v1/preferences/currency', route => route.fulfill({ json: { data: { displayCurrency: 'EUR', budgetCurrency: 'EUR', accountCurrencyOverrides: {}, exchangeRates: [] } } }));
  return calls;
}

for (const [width, theme] of [[320, 'dark'], [320, 'light'], [768, 'dark'], [768, 'light'], [1280, 'dark'], [1280, 'light']] as const) {
  test(`create account requires review and shows the new account at ${width} ${theme}`, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset');
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const selected = width === 768;
    const calls = await setup(page, width === 320, selected);
    await page.goto('/accounts');
    await page.getByRole('button', { name: 'Crear cuenta', exact: true }).press('Enter');
    const name = page.getByRole('textbox', { name: 'Nombre de la cuenta' });
    await expect(name).toBeFocused();
    await name.fill(details.name);
    const amount = page.getByRole('textbox', { name: /Saldo inicial/ });
    await amount.fill('-125,50');
    await page.getByLabel('Fecha del saldo inicial').fill(date);
    await page.getByRole('button', { name: 'Revisar nueva cuenta' }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Revisar la cuenta nueva' })).toBeFocused();
    expect(calls).toEqual([{ path: 'preview', body: details }]);
    await page.getByRole('button', { name: 'Confirmar y crear cuenta' }).press('Enter');
    await expect(page.getByRole('heading', { name: details.name, exact: true })).toBeVisible();
    await expect(page.getByText('Cuenta creada: ' + details.name)).toBeVisible();
    expect(calls).toEqual([{ path: 'preview', body: details }, { path: 'commit', body: { ...details, reviewToken, confirmed: true } }]);
    const importLink = page.getByRole('link', { name: 'Importar un extracto' });
    if (!selected) {
      await expect(importLink).toBeVisible();
      await expect(importLink).toHaveAttribute('href', '/movements#import-statement');
      await importLink.press('Enter');
      await expect(page.getByRole('heading', { name: 'Importar CSV, OFX o QFX compatible' })).toBeFocused();
      const tools = page.getByRole('region', { name: 'Registro e importación de movimientos' });
      await expect(tools.getByLabel('Cuenta destino')).toHaveValue('');
      await expect(tools.locator('input[type="file"]')).toHaveValue('');
      await tools.getByRole('button', { name: 'Cerrar importación' }).press('Enter');
      await expect(tools.getByRole('button', { name: 'Importar un extracto' })).toBeFocused();
    } else {
      await expect(page.getByText(/Inclúyela primero/)).toBeVisible();
      await expect(importLink).toHaveCount(0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('uncertain confirmation does not repeat the write and offers a list refresh', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  const calls = await setup(page, true, false, true);
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).press('Enter');
  await page.getByRole('textbox', { name: 'Nombre de la cuenta' }).fill(details.name);
  await page.getByRole('textbox', { name: /Saldo inicial/ }).fill('-125,50');
  await page.getByLabel('Fecha del saldo inicial').fill(date);
  await page.getByRole('button', { name: 'Revisar nueva cuenta' }).press('Enter');
  await page.getByRole('button', { name: 'Confirmar y crear cuenta' }).press('Enter');
  await expect(page.getByRole('alert')).toContainText('No se pudo verificar');
  await expect(page.getByRole('button', { name: 'Confirmar y crear cuenta' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Comprobar listado de cuentas' }).press('Enter');
  await expect(page.getByRole('heading', { name: details.name, exact: true })).toBeVisible();
  expect(calls).toHaveLength(2);
});


test('budget changed after review blocks creation without replay', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  const calls = await setup(page, true, false);
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).press('Enter');
  await page.getByRole('textbox', { name: 'Nombre de la cuenta' }).fill(details.name);
  await page.getByRole('textbox', { name: /Saldo inicial/ }).fill('-125,50');
  await page.getByLabel('Fecha del saldo inicial').fill(date);
  await page.getByRole('button', { name: 'Revisar nueva cuenta' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Revisar la cuenta nueva' })).toBeVisible();
  await page.route('**/api/v1/budgets', route => route.fulfill({ json: { data: [{ key: 'b'.repeat(64), active: true }], movementContext: 'd'.repeat(64) } }));
  await page.getByRole('button', { name: 'Confirmar y crear cuenta' }).press('Enter');
  await expect(page.getByRole('alert')).toContainText('No se ha enviado la creación');
  expect(calls).toEqual([{ path: 'preview', body: details }]);
  await expect(page.getByRole('textbox', { name: 'Nombre de la cuenta' })).toHaveValue(details.name);
});

test('known creation with currency pending cannot offer import before recovery', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  const calls = await setup(page, true, false, false, true);
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).press('Enter');
  await page.getByRole('textbox', { name: 'Nombre de la cuenta' }).fill(details.name);
  await page.getByRole('textbox', { name: /Saldo inicial/ }).fill('-125,50');
  await page.getByLabel('Fecha del saldo inicial').fill(date);
  await page.getByRole('button', { name: 'Revisar nueva cuenta' }).press('Enter');
  await page.getByRole('button', { name: 'Confirmar y crear cuenta' }).press('Enter');
  await expect(page.getByRole('alert')).toContainText('queda pendiente comprobar su divisa');
  await expect(page.getByRole('link', { name: 'Importar un extracto' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: details.name, exact: true })).toBeVisible();
  expect(calls).toHaveLength(2);
});


test('zero is explicit and changing a reviewed amount removes confirmation without writing', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  const calls = await setup(page, true, false);
  await page.route('**/api/v1/accounts/preview', async route => {
    calls.push({ path: 'preview', body: route.request().postDataJSON() });
    await route.fulfill({ json: { data: { name: details.name, offBudget: true, openingBalanceMinor: 0, openingDate: date, currency: 'EUR', reviewToken } } });
  });
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).press('Enter');
  await page.getByRole('textbox', { name: 'Nombre de la cuenta' }).fill(details.name);
  await page.getByRole('combobox', { name: 'Tipo de cuenta' }).selectOption('outside');
  const amount = page.getByRole('textbox', { name: /Saldo inicial/ });
  const preview = page.getByRole('button', { name: 'Revisar nueva cuenta' });
  await expect(preview).toBeDisabled();
  await amount.fill('1.234');
  await expect(preview).toBeDisabled();
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await amount.fill('0');
  await page.getByLabel('Fecha del saldo inicial').fill(date);
  await preview.press('Enter');
  await expect(page.getByRole('heading', { name: 'Revisar la cuenta nueva' })).toBeVisible();
  expect(calls).toEqual([{ path: 'preview', body: { ...details, offBudget: true, openingBalanceMinor: 0 } }]);
  await amount.fill('10');
  await expect(page.getByRole('button', { name: 'Confirmar y crear cuenta' })).toHaveCount(0);
  expect(calls).toHaveLength(1);
});

for (const [label, readback] of [
  ['closed account', { account: { closed: true } }],
  ['other account type', { account: { offBudget: true } }],
  ['different effective currency', { account: { currencyCode: 'GBP', nativeCurrencyCode: 'EUR' } }],
  ['unknown currency', { account: { currencyCode: null } }],
  ['missing from active accounts', { omitActive: true }],
] as const) {
  test(`inconsistent account readback blocks import: ${label}`, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset');
    const calls = await setup(page, true, false, false, false, readback);
    await page.goto('/accounts');
    await page.getByRole('button', { name: 'Crear cuenta', exact: true }).press('Enter');
    await page.getByRole('textbox', { name: 'Nombre de la cuenta' }).fill(details.name);
    await page.getByRole('textbox', { name: /Saldo inicial/ }).fill('-125,50');
    await page.getByLabel('Fecha del saldo inicial').fill(date);
    await page.getByRole('button', { name: 'Revisar nueva cuenta' }).press('Enter');
    await page.getByRole('button', { name: 'Confirmar y crear cuenta' }).press('Enter');
    await expect(page.getByText('Cuenta creada: ' + details.name)).toBeVisible();
    await expect(page.getByText(/No se puede confirmar la cuenta para importar/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Importar un extracto' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Comprobar listado de cuentas' }).press('Enter');
    await expect(page.getByText(/No se puede confirmar la cuenta para importar/)).toBeVisible();
    expect(calls).toHaveLength(2);
  });
}
