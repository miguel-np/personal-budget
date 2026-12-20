import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const accountIds = ['synthetic-account-1', 'synthetic-account-transfer-eur', 'synthetic-account-2'];
const guide = (page: Page) => page.getByText('Configuración guardada.', { exact: true });
const reviewLink = (page: Page) => page.getByRole('link', { name: 'Ver qué merece atención' });

test.beforeEach(async ({ request }) => {
  await request.post(fixture + '/__test__/reset');
  await request.put(fixture + '/api/v1/preferences/app', { data: { setupCompleted: false } });
});

async function completeSetup(page: Page, start = '/') {
  await page.goto(start);
  await page.getByRole('button', { name: 'Personalizar análisis', exact: true }).click();
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();
  await expect(page.getByRole('heading', { name: 'Define el periodo que quieres analizar' })).toBeVisible();
  await page.getByRole('button', { name: 'Guardar configuración' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
}

async function routeSummary(page: Page, result: 'ready' | 'empty' | 'partial' | 'other-accounts' | 'changed-scope' | 'error', afterSetup = () => false) {
  await page.route(/\/api\/v1\/reports\/summary\?/, async (route) => {
    if (result === 'error') return route.fulfill({ status: 503, json: { error: { message: 'No se pudo leer el periodo.' } } });
    const upstream = await route.fetch();
    const payload = await upstream.json();
    const transactionCount = result === 'empty' ? 0 : 2;
    const unconvertedCount = result === 'partial' ? 1 : 0;
    const scopeChanged = result === 'changed-scope' && afterSetup();
    const includedCount = scopeChanged ? 1 : 3;
    return route.fulfill({ response: upstream, json: { data: {
      ...payload.data,
      transactionCount, unconvertedTransactionCount: unconvertedCount, excludedTransferCount: 0,
      accountScope: {
        mode: scopeChanged ? 'selected' : 'all',
        accountIds: scopeChanged || result === 'other-accounts' ? accountIds.slice(0, 1) : accountIds,
      },
      coverage: {
        period: { startDate: payload.data.startDate, endDate: payload.data.endDate, temporalStatus: 'open', completeness: 'not_verified' },
        accounts: { totalCount: 3, openCount: 3, closedCount: 0, includedCount, excludedOpenCount: 3 - includedCount, unknownCurrencyCount: 0 },
        transactions: {
          observedCount: transactionCount, oldestObservedDate: null, newestObservedDate: null,
          uncategorizedCount: 0, unknownCurrencyCount: 0, unconvertedCount, excludedTransferCount: 0,
        },
        importHistoryStatus: 'not_recorded',
      },
    } } });
  });
}

test('first success offers one read-only next step and does not repeat after revisiting setup', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await routeSummary(page, 'ready');
  const writes: string[] = [];
  const requests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith('/api/')) return;
    requests.push(path);
    if (request.method() !== 'GET') writes.push(request.method() + ' ' + path);
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Ver mi resumen' }).click();
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeFocused();
  await expect(guide(page)).toBeVisible();
  await expect(reviewLink(page)).toHaveCount(1);
  await expect(page.getByText('Puedes revisar los avisos del periodo sin modificar tus movimientos.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ir a Movimientos' })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.size).toBe(2);

  const close = page.getByRole('button', { name: 'Cerrar bienvenida' });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    for (const control of [reviewLink(page), close]) {
      const box = await control.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
  }

  await expect(page.getByText('Cargando asuntos a revisar…', { exact: true })).toHaveCount(0);
  const before = requests.length;
  await reviewLink(page).press('Enter');
  await expect(page.getByRole('heading', { name: 'Qué merece tu atención' })).toBeFocused();
  expect(requests.length).toBe(before);
  await close.press('Enter');
  await expect(page.getByRole('heading', { name: 'Balance del periodo' })).toBeFocused();
  await expect(guide(page)).toHaveCount(0);
  expect(writes).toEqual([
    'PUT /api/v1/preferences/app',
  ]);
  await completeSetup(page, '/setup');
  await expect(page.getByRole('heading', { name: 'Balance del periodo' })).toBeVisible();
  await expect(guide(page)).toHaveCount(0);
});

test('first empty result reuses the Movimientos action and does not redirect by itself', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await routeSummary(page, 'empty');
  await completeSetup(page);
  await expect(guide(page)).toBeVisible();
  await expect(page.getByText('No se encontraron movimientos en las cuentas incluidas')).toBeVisible();
  const movements = page.getByRole('link', { name: 'Ir a Movimientos' });
  await expect(movements).toHaveCount(1);
  await expect(page.getByText('Puedes añadir un movimiento o importar un extracto de tu banco.')).toBeVisible();
  await expect(reviewLink(page)).toHaveCount(0);
  await movements.press('Enter');
  await expect(page).toHaveURL('/movements');
  await page.getByRole('link', { name: 'Resumen', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Balance del periodo' })).toBeVisible();
  await expect(guide(page)).toHaveCount(0);
});

for (const result of ['partial', 'other-accounts', 'error'] as const) {
  test('does not make a first-use suggestion for a report with ' + result, async ({ page }) => {
    await routeSummary(page, result);
    await completeSetup(page);
    if (result === 'error') await expect(page.getByText('No se pudo leer el periodo.')).toBeVisible();
    else await expect(page.getByRole('heading', { name: 'Balance del periodo' })).toBeVisible();
    await expect(guide(page)).toHaveCount(0);
    await expect(reviewLink(page)).toHaveCount(0);
  });
}

test('does not pass the first-use suggestion to a changed account selection', async ({ page }) => {
  let completed = false;
  await page.route('**/api/v1/preferences/app', async (route) => {
    const upstream = await route.fetch();
    if (route.request().method() === 'PUT' && upstream.ok()) completed = true;
    await route.fulfill({ response: upstream });
  });
  await page.route('**/api/v1/preferences/accounts', async (route) => {
    if (!completed || route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { data: {
      mode: 'selected', accountIds: accountIds.slice(0, 1), activeAccountIds: accountIds.slice(0, 1),
      label: 'Cuentas seleccionadas: Cuenta sintética', accountNames: ['Cuenta sintética'],
    } } });
  });
  await routeSummary(page, 'changed-scope', () => completed);
  await completeSetup(page);
  await expect(page.getByRole('heading', { name: 'Balance del periodo' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Cuentas seleccionadas: Cuenta sintética/ })).toBeVisible();
  await expect(guide(page)).toHaveCount(0);
  await expect(reviewLink(page)).toHaveCount(0);
});
