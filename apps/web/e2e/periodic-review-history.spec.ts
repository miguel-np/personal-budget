import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const endpoint = '/api/v1/reviews/periodic';
const endpointPattern = '**' + endpoint;
const dateField = (page: Page) => page.getByLabel('Fecha de referencia de la revisión');
const periodField = (page: Page) => page.getByLabel('Periodo de revisión');
const historyButton = (page: Page, type: string) => page.getByRole('button', { name: new RegExp('Preparar este periodo: ' + type) });

function dateOffset(date: Date, days: number) {
  const offset = new Date(date);
  offset.setUTCDate(offset.getUTCDate() + days);
  return offset.toISOString().slice(0, 10);
}
function syntheticRun(id: string, periodType: string, startDate: string, endDate: string) {
  return { id, periodType, startDate, endDate, status: 'completed', generatedAt: '2026-01-01T10:00:00Z', currency: 'EUR',
    accountScope: { mode: 'all', label: 'Ámbito histórico sintético', fingerprint: 'synthetic-historical-scope' }, items: [] };
}

test.use({ timezoneId: 'UTC' });

test('history prepares a week using current data and scope only on explicit generation', async ({ request, page }) => {
  const { fixtureTime } = await (await request.post(fixture + '/__test__/reset')).json() as { fixtureTime: string };
  const now = new Date(fixtureTime);
  await page.clock.setFixedTime(now);
  const daysSinceMonday = (now.getUTCDay() + 6) % 7;
  const lastMonday = dateOffset(now, -daysSinceMonday - 7);
  const lastSunday = dateOffset(now, -daysSinceMonday - 1);
  const scope = await request.put(fixture + '/api/v1/preferences/accounts', { data: { mode: 'selected', accountIds: ['synthetic-account-1'] } });
  expect(scope.ok()).toBe(true);
  await page.route(endpointPattern, (route) => route.request().method() === 'GET'
    ? route.fulfill({ json: { data: { version: 1, reviews: [syntheticRun('past-week', 'weekly', lastMonday, lastMonday)] } } })
    : route.continue());
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeFocused();
  const overview = page.getByRole('article', { name: 'Periodo y progreso de la revisión' });
  const oldRange = await overview.locator('.review-range').innerText();
  const requests: string[] = [];
  page.on('request', (entry) => {
    if (new URL(entry.url()).pathname.startsWith('/api/')) requests.push(entry.method());
  });
  const button = historyButton(page, 'Semanal');
  expect(await button.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await button.press('Enter');
  await expect(dateField(page)).toBeFocused();
  await expect(dateField(page)).toHaveValue(lastMonday);
  await expect(dateField(page)).toHaveAccessibleDescription(/los datos actuales y las cuentas incluidas ahora/);
  await expect(periodField(page)).toHaveValue('weekly');
  await expect(page.getByText('Estás viendo la última revisión generada.', { exact: false })).toBeVisible();
  await expect(overview.locator('.review-range')).toHaveText(oldRange);
  await expect(page.getByRole('button', { name: 'Marcar revisado' }).first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Aplazar 7 días' }).first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Abrir detalle' }).first()).toBeDisabled();
  expect(requests).toEqual([]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  const posted = page.waitForRequest((entry) => entry.method() === 'POST' && new URL(entry.url()).pathname === endpoint);
  const response = page.waitForResponse((entry) => entry.request().method() === 'POST' && new URL(entry.url()).pathname === endpoint);
  await page.getByRole('button', { name: 'Volver a generar' }).press('Enter');
  expect((await posted).postDataJSON()).toEqual({ periodType: 'weekly', anchorDate: lastMonday, timeZone: 'UTC' });
  const result = await (await response).json();
  expect(result.data.period).toMatchObject({ startDate: lastMonday, endDate: lastSunday });
  expect(result.data.run.accountScope.mode).toBe('selected');
  await expect(page.getByRole('heading', { name: 'Revisión semanal', exact: true })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Marcar revisado' }).first()).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Abrir detalle' }).first()).toBeEnabled();
  expect(requests.filter((method) => method !== 'GET')).toEqual(['POST']);
});

test('history blocks invalid and future ranges and locks a prepared month even if it matches the last form', async ({ request, page }) => {
  const { fixtureTime } = await (await request.post(fixture + '/__test__/reset')).json() as { fixtureTime: string };
  const now = new Date(fixtureTime);
  await page.clock.setFixedTime(now);
  const monthEnd = dateOffset(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth())), -1);
  const monthStart = monthEnd.slice(0, 7) + '-01';
  const future = dateOffset(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1)), 0);
  const rows = [syntheticRun('old-month', 'monthly', monthStart, monthEnd), syntheticRun('future', 'monthly', future, future),
    syntheticRun('invalid', 'weekly', '2026-02-31', '2026-03-05'), syntheticRun('wrong-anchor', 'monthly', '2025-12-03', '2025-12-31')];
  const { promise: release, resolve } = Promise.withResolvers<void>();
  let delay = true;
  await page.route(endpointPattern, async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { data: { version: 1, reviews: rows } } });
    if (delay) await release;
    return route.continue();
  });
  await page.goto('/review');
  const buttons = page.getByRole('button', { name: /^Preparar este periodo:/ });
  const month = historyButton(page, 'Mensual');
  await expect(buttons).toHaveCount(1);
  await month.press('Space');
  await expect(dateField(page)).toBeFocused();
  await expect(dateField(page)).toHaveValue(monthStart);
  await expect(periodField(page)).toHaveValue('monthly');
  try {
    await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
    await expect(month).toBeDisabled();
  } finally { delay = false; resolve(); }
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeFocused();
  const review = page.getByRole('button', { name: 'Marcar revisado' }).first();
  await expect(review).toBeEnabled();
  await month.press('Enter');
  await expect(dateField(page)).toBeFocused();
  await expect(dateField(page)).toHaveValue(monthStart);
  await expect(review).toBeDisabled();
});

for (const mode of ['evidence', 'action', 'error', 'error-evidence', 'unmount'] as const) {
  test('saving a review decision preserves deliberate focus: ' + mode, async ({ request, page }) => {
    const { fixtureTime } = await (await request.post(fixture + '/__test__/reset')).json() as { fixtureTime: string };
    await page.clock.setFixedTime(new Date(fixtureTime));
    await page.setViewportSize({ width: 320, height: 640 });
    const pause = mode === 'action';
    const fails = mode === 'error' || mode === 'error-evidence';
    const movesToEvidence = mode === 'evidence' || mode === 'error-evidence';
    const { promise: release, resolve } = Promise.withResolvers<void>();
    let decisionRequests = 0;
    await page.route('**/api/v1/reviews/periodic/*/items', async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      decisionRequests += 1;
      await release;
      if (fails) {
        return route.fulfill({ status: 503, json: { error: { message: 'No se pudo guardar la decisión.' } } });
      }
      return route.continue();
    });

    await page.goto('/review');
    await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
    const card = page.locator('[data-review-finding]').filter({
      has: page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar' }),
    });
    const heading = card.getByRole('heading', { level: 4 });
    const action = card.getByRole('button', { name: pause ? 'Aplazar 7 días' : 'Marcar revisado' });
    const evidence = card.locator('summary').filter({ hasText: 'Ver evidencia y criterio' });
    const accountsSearch = page.getByRole('searchbox', { name: 'Buscar cuentas' });
    let completedDecision: ReturnType<Page['waitForResponse']> | undefined;
    try {
      await action.press('Enter');
      await expect(card.getByText('Guardando decisión…')).toBeVisible();
      await expect(action).toBeFocused();
      if (movesToEvidence) {
        await evidence.press('Enter');
        await expect(evidence).toBeFocused();
        await expect(evidence.locator('..')).toHaveAttribute('open', '');
      }
      if (mode === 'unmount') {
        await page.getByRole('link', { name: 'Cuentas', exact: true }).press('Enter');
        await expect(card).toHaveCount(0);
        await accountsSearch.focus();
        completedDecision = page.waitForResponse((response) =>
          response.request().method() === 'GET' && new URL(response.url()).pathname === endpoint);
      }
    } finally { resolve(); }

    if (completedDecision) {
      expect((await completedDecision).ok()).toBe(true);
      await expect(accountsSearch).toBeFocused();
    } else if (fails) {
      await expect(card.getByRole('alert')).toHaveText('No se pudo guardar la decisión.');
      await expect(action).toBeEnabled();
      await expect(movesToEvidence ? evidence : action).toBeFocused();
      await expect(card.getByText('Pendiente', { exact: true })).toBeVisible();
    } else {
      await expect(card.getByText(pause ? /^Aplazado hasta /u : 'Revisado', { exact: !pause })).toBeVisible();
      await expect(action).toHaveCount(0);
      if (movesToEvidence) {
        await expect(evidence).toBeFocused();
        await expect(evidence.locator('..')).toHaveAttribute('open', '');
      } else {
        await expect(heading).toBeFocused();
      }
    }
    expect(decisionRequests).toBe(1);
  });
}
