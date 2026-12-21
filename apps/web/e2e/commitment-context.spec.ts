import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const commitment = {
  id: '6f880fdc-256d-4c25-a722-148dd9a69a21', title: 'Seguro sintético', amountMinor: 36_000,
  date: '2099-12-01', direction: 'expense', frequency: 'yearly', status: 'active', currency: 'EUR',
  scopeMatches: true, currencyMatches: true,
};

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('an unfinished commitment cannot move to another account scope, even during the preference save', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const calls: unknown[] = [];
  let selectionSaved!: () => void;
  let releaseScope!: () => void;
  const accountSaved = new Promise<void>((resolve) => { selectionSaved = resolve; });
  const delayedScope = new Promise<void>((resolve) => { releaseScope = resolve; });
  let scopeWrites = 0;
  let scope: { mode: 'all' | 'selected'; label: string; accountIds: string[] } | undefined;
  await page.route(/\/api\/v1\/planning\?month=/u, async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    if (scope) payload.data.accountScope = scope;
    payload.data.commitments = [commitment];
    await route.fulfill({ response, json: payload });
  });
  await page.route('**/api/v1/preferences/accounts', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    scope = (await response.json()).data;
    if (++scopeWrites === 1) {
      selectionSaved();
      await delayedScope;
    }
    await route.fulfill({ response });
  });
  await page.route('**/api/v1/planning/commitments/' + commitment.id, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    calls.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: commitment } });
  });

  await page.goto('/goals');
  const edit = page.locator('.commitment-card').getByRole('button', { name: 'Editar' });
  const field = page.getByRole('textbox', { name: 'Concepto', exact: true });
  const save = page.getByRole('button', { name: 'Guardar compromiso', exact: true });
  const scopeSave = page.getByRole('button', { name: 'Guardar ámbito' });
  await edit.press('Enter');
  await field.fill('Borrador original');
  const selectAccounts = async () => {
    await page.getByLabel('Seleccionar cuentas').check();
    await page.getByRole('group', { name: 'Cuentas seleccionadas para análisis' })
      .getByRole('checkbox', { name: 'Cuenta sintética secundaria' }).check();
    await scopeSave.click();
  };
  await selectAccounts();
  await accountSaved;
  try {
    await expect(save).toBeDisabled();
    await expect(page.getByText('Comprobando las cuentas y la divisa.', { exact: false })).toBeVisible();
    await field.press('Enter');
    expect(calls).toEqual([]);
  } finally { releaseScope(); }
  await expect(page.locator('.planning-context-strip')).toContainText('Cuenta sintética secundaria');
  await expect(save).toBeDisabled();
  await expect(edit).toBeDisabled();
  await expect(field).toHaveValue('Borrador original');
  await field.press('Enter');
  expect(calls).toEqual([]);

  await page.getByRole('button', { name: 'Seleccionar todas', exact: true }).click();
  await scopeSave.click();
  await expect(save).toBeEnabled();
  await expect(field).toHaveValue('Borrador original');
  expect(calls).toEqual([]);

  await selectAccounts();
  await expect(save).toBeDisabled();
  const discard = page.getByRole('button', { name: 'Descartar borrador' });
  await discard.press('Enter');
  const dialog = page.getByRole('alertdialog', { name: '¿Descartar los cambios del compromiso?' });
  await expect(dialog.getByRole('button', { name: 'Cancelar', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(discard).toBeFocused();
  await dialog.waitFor({ state: 'hidden' });
  await discard.press('Enter');
  await dialog.getByRole('button', { name: 'Descartar cambios' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Compromisos guardados (1)' })).toBeFocused();
  expect(calls).toEqual([]);
  await edit.press('Enter');
  await expect(field).toHaveValue(commitment.title);
  const refresh = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/v1/planning' && response.request().method() === 'GET');
  await save.press('Enter');
  await expect(page.getByText('Compromiso actualizado.')).toBeVisible();
  await refresh;
  expect(calls).toEqual([expect.objectContaining({ title: commitment.title, amountMinor: 36_000,
    expectedContext: { currency: 'EUR', scope: { mode: 'selected', accountIds: ['synthetic-account-2'] } },
  })]);
});

test('a concurrent currency change keeps a new commitment in its original currency until checked again', async ({ page, request }) => {
  const writes: unknown[] = [];
  await page.route('**/api/v1/planning/commitments', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    writes.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: {
      code: 'PLANNING_CONTEXT_CHANGED', message: 'Han cambiado las cuentas o la divisa del análisis. No se ha guardado el compromiso.',
    } } });
  });
  await page.goto('/goals');
  await page.getByText('Añadir compromiso futuro', { exact: true }).press('Enter');
  const input = page.getByRole('textbox', { name: 'Concepto', exact: true });
  const amount = page.getByLabel('Importe positivo (EUR)');
  const add = page.getByRole('button', { name: 'Añadir compromiso', exact: true });
  await input.fill('Borrador sin guardar');
  await amount.fill('360,00');
  const currency = (displayCurrency: string) => request.put(fixture + '/api/v1/preferences/currency', { data: {
    displayCurrency, accountCurrencyOverrides: {}, exchangeRates: [],
  } });
  expect((await currency('USD')).ok()).toBe(true);
  await add.press('Enter');
  await expect(page.locator('.planning-context-strip')).toContainText('USD');
  await expect(add).toBeDisabled();
  await expect(amount).toHaveValue('360,00');
  await expect(input).toHaveValue('Borrador sin guardar');
  await input.press('Enter');
  expect(writes).toEqual([expect.objectContaining({ amountMinor: 36_000,
    expectedContext: { currency: 'EUR', scope: { mode: 'all', accountIds: [] } },
  })]);
  expect((await currency('EUR')).ok()).toBe(true);
  await page.getByRole('button', { name: 'Comprobar cuentas y divisa' }).press('Enter');
  await expect(add).toBeEnabled();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Borrador sin guardar');
  expect(writes).toHaveLength(1);
});
