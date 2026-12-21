import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const asOfDate = '2026-11-01';
const endDate = '2026-11-30';
const actualEvents = [
  { id: 'later', date: '2026-11-06', amountMinor: -2500, source: 'actual_transaction', label: 'Compra posterior', isTransfer: false },
  { id: 'salary', date: '2026-11-04', amountMinor: 120000, source: 'actual_transaction', label: 'Nómina sintética', isTransfer: false, clearedStatus: 'pending' },
  { id: 'transfer', date: '2026-11-02', amountMinor: -3000, source: 'actual_transaction', label: 'Transferencia propia', isTransfer: true },
  { id: 'unknown', date: '2026-11-03', amountMinor: -2000, source: 'actual_transaction', label: 'Origen de movimiento sin verificar' },
];
const manualEvents = [
  { id: 'unlinked', date: asOfDate, amountMinor: 1500, source: 'manual_commitment', label: 'Fuera del cálculo' },
  { id: 'rent', date: '2026-11-03', amountMinor: -50000, source: 'manual_commitment', label: 'Alquiler anotado' },
];
const confirmedRecurringEvents = [
  { id: 'subscription', date: '2026-11-05', amountMinor: -8500, source: 'confirmed_recurring', label: 'Seguro periódico anotado' },
];
const candidate = {
  id: 'candidate', date: '2026-11-02', amountMinor: -1000, source: 'recurring_candidate',
  label: 'Candidato sin confirmar', candidateId: 'candidate-id',
};
const scenarioEvent = {
  id: 'scenario', date: '2026-11-08', amountMinor: -1250, source: 'scenario', label: 'Pago hipotético',
};

const accountA = 'synthetic-account-1';
const accountB = 'synthetic-account-2';
const allAccounts = [accountA, 'synthetic-account-transfer-eur', accountB];
const allScope = { mode: 'all', accountIds: allAccounts, label: 'Todas las cuentas abiertas (3)' };

function exampleResponse(scenario: boolean, possibleDuplicates = false, accountScope = allScope) {
  const events = [...actualEvents, ...manualEvents.slice(1), ...confirmedRecurringEvents, ...(scenario ? [scenarioEvent] : [])];
  const timeline = ['02', '03', '04', '05', '06', '08'].map((day) => {
    const date = '2026-11-' + day;
    return {
      date, actualNetChangeMinor: 0, actualClearedCount: 0, actualPendingCount: 0, actualUnknownCount: 0,
      commitmentNetChangeMinor: 0, confirmedRecurringNetChangeMinor: 0, recurringCandidateNetChangeMinor: 0,
      scenarioNetChangeMinor: 0, projectedBalanceMinor: 250000,
      eventIds: events.filter((event) => event.date === date).map((event) => event.id),
    };
  });
  return { data: {
    asOfDate, endDate, currency: 'EUR', accountScope, openingBalanceMinor: 250000, unknownOpeningAccounts: [],
    actualEvents, manualEvents, confirmedRecurringEvents, recurringCandidates: [], recurringCandidateEvents: [candidate],
    scenarioEvents: scenario ? [scenarioEvent] : [], duplicateCommitmentIds: [],
    possibleDuplicateCommitments: possibleDuplicates ? ['Alquiler anotado · 2026-11-03'] : [],
    projection: {
      asOfDate, startDate: asOfDate, endDate, openingBalanceMinor: 250000, endingBalanceMinor: 300000,
      minimumProjectedBalanceMinor: 200000, minimumBalanceDate: '2026-11-03', reserveMinor: null,
      totalInflowMinor: 120000, totalOutflowMinor: 66500, netChangeMinor: 53500, timeline,
      sourceTotals: {}, assumptions: [], warnings: [],
    },
    notes: [],
  } };
}

test('discloses only the first three known cash events from a current base calculation', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date('2026-11-01T12:00:00Z'));
  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const requests: string[] = [];
  const foreign: string[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/')) requests.push(req.method() + ' ' + url.pathname);
    if (url.origin !== 'http://127.0.0.1:4173') foreign.push(url.origin);
  });
  await page.route('**/api/v1/cash-flow/project', (route) =>
    route.fulfill({ json: exampleResponse(Boolean(route.request().postDataJSON().scenario)) }));

  await page.goto('/planning');
  const panel = page.locator('#planning-cash-flow');
  const upcoming = panel.locator('.cash-flow-upcoming');
  const toggle = upcoming.getByText('Próximos cobros y pagos', { exact: true });
  const base = panel.getByRole('button', { name: 'Calcular flujo de caja' });
  await expect(upcoming).toHaveCount(0);
  await base.press('Enter');
  await expect(toggle).toBeInViewport({ ratio: 0.99 });
  await expect(upcoming.getByRole('listitem')).toHaveCount(0);
  const requestCount = requests.length;
  await toggle.press('Enter');
  await expect(toggle).toBeFocused();
  await expect(upcoming.getByRole('listitem')).toHaveCount(3);
  await expect(upcoming.getByRole('listitem').nth(0)).toContainText('Alquiler anotado');
  await expect(upcoming.getByRole('listitem').nth(0)).toContainText('Pago · Compromiso anotado');
  await expect(upcoming.getByRole('listitem').nth(0)).toContainText(/-500,00\s*€/);
  await expect(upcoming.getByRole('listitem').nth(0).locator('time')).toHaveAttribute('datetime', '2026-11-03');
  await expect(upcoming.getByRole('listitem').nth(1)).toContainText('Nómina sintética');
  await expect(upcoming.getByRole('listitem').nth(1)).toContainText('Cobro · Movimiento registrado, pendiente');
  await expect(upcoming.getByRole('listitem').nth(2)).toContainText('Seguro periódico anotado');
  await expect(upcoming.getByRole('listitem').nth(2)).toContainText('Compromiso periódico');
  await expect(upcoming).not.toContainText(/Transferencia propia|Candidato sin confirmar|Fuera del cálculo|Compra posterior|Origen de movimiento sin verificar/);

  for (const [width, height, colorScheme] of [[320, 667, 'dark'], [390, 844, 'light'], [1280, 900, 'dark']] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    expect((await toggle.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await toggle.press('Space');
  await expect(toggle).toBeFocused();
  await expect(upcoming.getByRole('listitem')).toHaveCount(0);
  expect(requests.length).toBe(requestCount);
  await expect(panel.getByRole('heading', { name: 'Detalle de eventos que alimentan la proyección' })).toBeVisible();

  await panel.getByLabel('Fecha', { exact: true }).fill('2026-11-08');
  await panel.getByLabel('Importe (EUR)', { exact: true }).fill('12,50');
  await panel.getByRole('button', { name: 'Simular sin guardar' }).press('Enter');
  await expect(panel.getByText('Escenario de gasto o ingreso', { exact: true })).toBeVisible();
  await expect(upcoming).toHaveCount(0);
  expect(requests.filter((entry) => !entry.startsWith('GET '))).toEqual([
    'POST /api/v1/cash-flow/project', 'POST /api/v1/cash-flow/project',
  ]);
  expect(foreign).toEqual([]);
  expect((await (await request.get(fixture + '/__test__/state')).json()).transactionWrites).toBe(0);
});

test('withholds the quick view for an old calculation or possible duplicate payments', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date('2026-11-01T12:00:00Z'));
  let outcome: 'valid' | 'error' | 'duplicates' | 'short-range' = 'valid';
  await page.route('**/api/v1/cash-flow/project', (route) => {
    if (outcome === 'error') return route.fulfill({ status: 503, json: { error: { message: 'No se pudo actualizar el saldo.' } } });
    const example = exampleResponse(false, outcome === 'duplicates');
    if (outcome === 'short-range') {
      example.data.endDate = '2026-11-29';
      example.data.projection.endDate = '2026-11-29';
    }
    return route.fulfill({ json: example });
  });
  await page.goto('/planning');
  const panel = page.locator('#planning-cash-flow');
  const calculate = panel.getByRole('button', { name: 'Calcular flujo de caja' });
  const quickView = panel.locator('.cash-flow-upcoming');

  await calculate.press('Enter');
  await expect(quickView).toBeVisible();
  await panel.getByLabel('Reserva mínima opcional (EUR)').fill('10');
  await expect(quickView).toHaveCount(0);
  await panel.getByLabel('Reserva mínima opcional (EUR)').fill('');
  await expect(quickView).toBeVisible();

  await panel.getByLabel('Horizonte').selectOption('7');
  await expect(panel.getByText(/Ves el cálculo anterior/)).toBeVisible();
  await expect(quickView).toHaveCount(0);
  outcome = 'error';
  await calculate.press('Enter');
  await expect(panel.getByText('Último cálculo disponible.')).toBeVisible();
  await expect(quickView).toHaveCount(0);
  await panel.getByLabel('Horizonte').selectOption('30');
  outcome = 'duplicates';
  await calculate.press('Enter');
  await expect(panel.getByText(/Posibles duplicados conservados en el cálculo/)).toBeVisible();
  await expect(quickView).toHaveCount(0);

  outcome = 'short-range';
  await calculate.press('Enter');
  await expect(panel.locator('.cash-flow-result-header')).toContainText('2026-11-29');
  await expect(quickView).toHaveCount(0);
});

for (const stage of ['settled', 'late base', 'late scenario'] as const) {
  test('does not show results from the previous account scope: ' + stage, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset');
    await request.put(fixture + '/api/v1/preferences/accounts', { data: { mode: 'selected', accountIds: [accountA] } });
    await page.clock.setFixedTime(new Date('2026-11-01T12:00:00Z'));

    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let projections = 0;
    const delayed = stage !== 'settled';
    await page.route('**/api/v1/cash-flow/project', async (route) => {
      const preferences = await (await request.get(fixture + '/api/v1/preferences/accounts')).json();
      const scope = { mode: preferences.data.mode, accountIds: preferences.data.activeAccountIds, label: 'Cuentas seleccionadas: Mismo nombre' };
      const input = route.request().postDataJSON();
      const example = exampleResponse(Boolean(input.scenario), false, scope);
      if (scope.accountIds.includes(accountB)) {
        example.data.projection.endingBalanceMinor = 450000;
        example.data.manualEvents = example.data.manualEvents.map((event) =>
          event.id === 'rent' ? { ...event, label: 'Alquiler de la segunda cuenta' } : event);
      }
      if (++projections === 2 && delayed) {
        waiting.resolve();
        await release.promise;
      }
      await route.fulfill({ json: example });
    });

    try {
      await page.goto('/planning');
      const panel = page.locator('#planning-cash-flow');
      const quickView = panel.locator('.cash-flow-upcoming');
      const calculate = panel.getByRole('button', { name: 'Calcular flujo de caja' });
      await calculate.press('Enter');
      await quickView.getByText('Próximos cobros y pagos').press('Enter');
      await expect(quickView).toContainText('Alquiler anotado');
      const final = panel.locator('.stat-card').filter({ hasText: 'Saldo final proyectado' });
      await expect(final).toContainText(/3[.\s]?000,00\s*€/u);
      const simulate = panel.getByRole('button', { name: 'Simular sin guardar' });
      const amount = panel.getByLabel('Importe (EUR)', { exact: true });
      await panel.getByLabel('Fecha', { exact: true }).fill('2026-11-08');
      await amount.fill('12,50');
      if (delayed) {
        if (stage === 'late scenario') await simulate.press('Enter');
        else await calculate.press('Enter');
        await waiting.promise;
      }
      const accounts = page.getByRole('region', { name: 'Cuentas incluidas' });
      await accounts.getByRole('checkbox', { name: 'Cuenta sintética', exact: true }).uncheck();
      await accounts.getByRole('checkbox', { name: 'Cuenta sintética secundaria', exact: true }).check();
      await accounts.getByRole('button', { name: 'Guardar ámbito' }).press('Enter');
      await expect(accounts.getByRole('status')).toContainText('Ámbito de análisis guardado localmente.');
      const guidance = panel.getByText('Las cuentas o sus datos han cambiado.', { exact: false });
      await expect(guidance).toBeVisible();
      await expect(quickView).toHaveCount(0);
      await expect(final).toHaveCount(0);
      await expect(simulate).toHaveCount(0);
      await expect(panel.getByRole('heading', { name: 'Detalle de eventos que alimentan la proyección' })).toHaveCount(0);

      release.resolve();
      await expect(calculate).toBeEnabled();
      await expect(guidance).toBeVisible();
      await expect(panel.locator('.cash-flow-result-header')).toHaveCount(0);
      await expect(simulate).toHaveCount(0);
      expect(projections).toBe(delayed ? 2 : 1);

      await calculate.press('Enter');
      await expect(final).toContainText(/4[.\s]?500,00\s*€/u);
      await expect(guidance).toHaveCount(0);
      await expect(amount).toHaveValue('12,50');
      await expect(simulate).toBeEnabled();
      await expect(panel.locator('.cash-flow-result-header')).toContainText('Cuentas seleccionadas: Mismo nombre');
      await quickView.getByText('Próximos cobros y pagos').press('Enter');
      await expect(quickView).toContainText('Alquiler de la segunda cuenta');
      await expect(quickView).not.toContainText('Alquiler anotado');
      expect(projections).toBe(delayed ? 3 : 2);
    } finally {
      release.resolve();
    }
  });
}

test('cash-flow withholds amounts when the returned account identity cannot be verified', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date('2026-11-01T12:00:00Z'));
  let attempts = 0;
  await page.route('**/api/v1/cash-flow/project', (route) => {
    attempts += 1;
    const response = exampleResponse(false);
    if (attempts === 1) return route.fulfill({ json: { data: { ...response.data, accountScope: undefined } } });
    if (attempts === 2) return route.fulfill({ json: { data: { ...response.data, accountScope: { mode: 'all', label: allScope.label } } } });
    if (attempts === 3) response.data.accountScope = { ...allScope, accountIds: [accountB] };
    if (attempts === 4) response.data.accountScope = { ...allScope, mode: 'selected' };
    if (attempts === 5) response.data.accountScope = { ...allScope, accountIds: [...allScope.accountIds].reverse() };
    return route.fulfill({ json: response });
  });

  await page.goto('/planning');
  const panel = page.locator('#planning-cash-flow');
  const calculate = panel.getByRole('button', { name: 'Calcular flujo de caja' });
  for (const stage of [1, 2, 3, 4]) {
    await calculate.press('Enter');
    await expect(panel.getByRole('alert')).toContainText('No se pudo confirmar con qué cuentas se calculó la proyección.');
    await expect(calculate).toBeEnabled();
    await expect(panel.locator('.cash-flow-result-header')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Simular sin guardar' })).toHaveCount(0);
    expect(attempts).toBe(stage);
  }
  await calculate.press('Enter');
  await expect(panel.locator('.cash-flow-result-header')).toBeVisible();
  expect(attempts).toBe(5);
});


for (const mode of ['all', 'selected'] as const) {
  test('an explicitly empty ' + mode + ' scope keeps the unknown balance and no quick agenda', async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset');
    await page.setViewportSize({ width: 320, height: 667 });
    await page.clock.setFixedTime(new Date('2026-11-01T12:00:00Z'));
    const label = mode === 'all' ? 'Todas las cuentas abiertas (0)' : 'Ninguna cuenta seleccionada';
    const writes: string[] = [];
    page.on('request', (entry) => {
      const path = new URL(entry.url()).pathname;
      if (path.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method() + ' ' + path);
    });
    if (mode === 'selected') {
      expect((await request.put(fixture + '/api/v1/preferences/accounts', { data: { mode, accountIds: [] } })).ok()).toBe(true);
    } else {
      await page.route('**/api/v1/accounts', (route) => route.fulfill({ json: { data: [] } }));
      await page.route('**/api/v1/preferences/accounts', (route) =>
        route.fulfill({ json: { data: { mode, accountIds: [], activeAccountIds: [], accountNames: [], label } } }));
    }
    await page.route('**/api/v1/cash-flow/project', (route) => {
      const response = exampleResponse(false, false, { mode, accountIds: [], label });
      return route.fulfill({ json: { data: {
        ...response.data, openingBalanceMinor: null, actualEvents: [], manualEvents: [], confirmedRecurringEvents: [], recurringCandidateEvents: [],
        projection: { ...response.data.projection, openingBalanceMinor: null, endingBalanceMinor: null, minimumProjectedBalanceMinor: null,
          minimumBalanceDate: null, totalInflowMinor: 0, totalOutflowMinor: 0, netChangeMinor: 0, timeline: [],
          warnings: ['El ámbito no contiene cuentas; selecciona cuentas antes de estimar saldo.'] },
      } } });
    });

    await page.goto('/planning');
    const panel = page.locator('#planning-cash-flow');
    await panel.getByRole('button', { name: 'Calcular flujo de caja' }).press('Enter');
    await expect(panel.locator('.cash-flow-result-header')).toContainText(label);
    await expect(panel.locator('.stat-card').filter({ hasText: 'Saldo final proyectado' })).toContainText('Desconocido');
    await expect(panel.getByText('El ámbito no contiene cuentas; selecciona cuentas antes de estimar saldo.')).toBeVisible();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel.locator('.cash-flow-upcoming')).toHaveCount(0);
    expect(writes).toEqual(['POST /api/v1/cash-flow/project']);
  });
}

test('missing preference account IDs are not treated as an explicit empty scope', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.route('**/api/v1/preferences/accounts', (route) =>
    route.fulfill({ json: { data: { mode: 'all', accountIds: [], label: 'Ámbito sin verificar' } } }));
  const writes: string[] = [];
  page.on('request', (entry) => {
    const path = new URL(entry.url()).pathname;
    if (path.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method() + ' ' + path);
  });
  await page.goto('/planning');
  const panel = page.locator('#planning-cash-flow');
  await panel.getByRole('button', { name: 'Calcular flujo de caja' }).press('Enter');
  await expect(panel.getByRole('alert')).toContainText('No se pudo confirmar con qué cuentas se calcularía la proyección.');
  await expect(panel.locator('.cash-flow-result-header')).toHaveCount(0);
  expect(writes).toEqual([]);
});
