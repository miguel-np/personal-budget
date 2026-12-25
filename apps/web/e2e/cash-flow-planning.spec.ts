import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';
const allScope = { mode: 'all', accountIds: ['synthetic-account-1', 'synthetic-account-transfer-eur', 'synthetic-account-2'],
  label: 'Todas las cuentas abiertas (3)' };

test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

test('distinguishes recorded inputs, projected reserve and a non-persisted scenario on mobile', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  let calls = 0;
  const nonReads: string[] = [];
  page.on('request', (entry) => {
    const url = new URL(entry.url());
    if (url.pathname.startsWith('/api/') && entry.method() !== 'GET') nonReads.push(entry.method() + ' ' + url.pathname);
  });
  await page.route('**/api/v1/cash-flow/project', async (route) => {
    const body = route.request().postDataJSON() as { reserveMinor: number; scenario?: { date: string; direction: 'expense' | 'income'; amountMinor: number; label: string } };
    calls += 1;
    const scenario = body.scenario;
    const scenarioMinor = scenario ? (scenario.direction === 'expense' ? -scenario.amountMinor : scenario.amountMinor) : 0;
    const ending = scenario ? 13_000 + scenarioMinor : null;
    const minimum = ending === null ? null : Math.min(13_000, ending);
    expect(body.reserveMinor).toBe(10_000);
    if (calls === 1) expect(scenario).toBeUndefined();
    else expect(scenario).toMatchObject({ date: '2027-01-03', direction: calls === 2 ? 'expense' : 'income', amountMinor: 5_000 });
    const dates = { asOfDate: '2027-01-01', startDate: '2027-01-01', endDate: '2027-01-30' };
    await route.fulfill({ json: { data: {
      ...dates, currency: 'EUR', accountScope: allScope, unknownOpeningAccounts: [], actualEvents: [], manualEvents: [],
      duplicateCommitmentIds: [], possibleDuplicateCommitments: [], notes: [],
      scenarioEvents: scenario ? [{ ...scenario, id: 'scenario', amountMinor: scenarioMinor, source: 'scenario' }] : [],
      projection: { ...dates, openingBalanceMinor: minimum === null ? null : 13_000, endingBalanceMinor: ending,
        minimumProjectedBalanceMinor: minimum, minimumBalanceDate: minimum === null ? null : scenarioMinor < 0 ? '2027-01-03' : '2027-01-01', reserveMinor: 10_000,
        firstReserveBreachDate: scenarioMinor < 0 ? '2027-01-03' : null,
        totalInflowMinor: Math.max(0, scenarioMinor), totalOutflowMinor: Math.max(0, -scenarioMinor), netChangeMinor: scenarioMinor,
        warnings: [], assumptions: [], timeline: [], sourceTotals: {} },
    } } });
  });
  await page.goto('/planning');
  await page.getByLabel('Reserva mínima opcional (EUR)').fill('100');
  await page.getByLabel('Reserva mínima opcional (EUR)').press('Enter');
  await expect(page.getByText('No puede evaluarse sin conocer el saldo inicial.', { exact: false })).toBeVisible();
  await expect(page.getByText('Proyección con datos registrados')).toBeVisible();
  const scenario = page.getByRole('region', { name: 'Simular un cobro o un pago' });
  await scenario.getByLabel('Fecha').fill('2027-01-03');
  await scenario.getByLabel('Importe (EUR)').fill('50');
  await scenario.getByRole('button', { name: 'Simular sin guardar' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Escenario de gasto o ingreso')).toBeVisible();
  await expect(page.getByText('El saldo caería por debajo de la reserva el 2027-01-03.')).toBeVisible();
  await expect(scenario.getByText('Comprueba cómo cambiaría el saldo proyectado, sin guardar movimientos o compromisos ni modificar el presupuesto.', { exact: true })).toBeVisible();
  const expense = page.getByRole('row').filter({ hasText: 'Pago hipotético' });
  await expect(expense.getByRole('cell', { name: /-50,00\s*€/u })).toBeVisible();

  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const direction = scenario.getByRole('combobox');
  await direction.selectOption({ label: 'Ingreso' });
  await expect(direction).toHaveValue('income');
  await scenario.getByLabel('Descripción', { exact: true }).fill('Cobro hipotético');
  await scenario.getByRole('button', { name: 'Simular sin guardar' }).press('Enter');
  const income = page.getByRole('row').filter({ hasText: 'Cobro hipotético' });
  await expect(income.getByRole('cell', { name: /^50,00\s*€$/u })).toBeVisible();
  await expect(page.getByText('El saldo caería por debajo de la reserva el 2027-01-03.')).toHaveCount(0);
  const jumps = page.getByRole('navigation', { name: 'En esta página' });
  await jumps.getByRole('link', { name: 'Deudas' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#planning-debts$/);
  await jumps.getByRole('link', { name: 'Flujo de caja' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#planning-cash-flow$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(calls).toBe(3);
  expect(nonReads).toEqual(Array(3).fill('POST /api/v1/cash-flow/project'));
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});

test('cash-flow projection separates actual movements, commitments and unsaved scenarios', async ({ page, request }) => {
  const submittedBodies: { horizonDays: number; reserveMinor?: number; recurringCandidateIds?: string[]; scenario?: { date: string; amountMinor: number; direction: 'income' | 'expense'; label: string } }[] = [];
  await page.route('**/api/v1/cash-flow/project', async (route) => {
    const body = route.request().postDataJSON() as { horizonDays: number; reserveMinor?: number; recurringCandidateIds?: string[]; scenario?: { date: string; amountMinor: number; direction: 'income' | 'expense'; label: string } };
    submittedBodies.push(body);
    const hasScenario = Boolean(body.scenario);
    const scenarioMinor = hasScenario ? (body.scenario.direction === 'expense' ? -body.scenario.amountMinor : body.scenario.amountMinor) : 0;
    const selectedRecurring = body.recurringCandidateIds?.includes('rc_aaaaaaaaaaaaaaaaaaaaaaaa') ?? false;
    const recurringMinor = selectedRecurring ? -2_000 : 0;
    const projection = {
      isEstimate: true, asOfDate: '2026-11-01', startDate: '2026-11-01', endDate: '2026-11-30',
      openingBalanceMinor: 200_000, endingBalanceMinor: 138_000 + scenarioMinor + recurringMinor,
      minimumProjectedBalanceMinor: 138_000 + scenarioMinor + recurringMinor, minimumBalanceDate: '2026-11-05',
      firstDeficitDate: null, reserveMinor: body.reserveMinor ?? null, firstReserveBreachDate: null,
      totalInflowMinor: 0, totalOutflowMinor: 62_000 + Math.abs(scenarioMinor), netChangeMinor: -62_000 + scenarioMinor,
      timeline: [{
        date: '2026-11-05', actualNetChangeMinor: -12_000, actualClearedCount: 0, actualPendingCount: 1, actualUnknownCount: 0,
        commitmentNetChangeMinor: -50_000, confirmedRecurringNetChangeMinor: 0,
        recurringCandidateNetChangeMinor: recurringMinor, scenarioNetChangeMinor: scenarioMinor,
        totalInflowMinor: 0, totalOutflowMinor: 62_000 + Math.abs(scenarioMinor) + Math.abs(recurringMinor),
        netChangeMinor: -62_000 + scenarioMinor + recurringMinor, projectedBalanceMinor: 138_000 + scenarioMinor + recurringMinor,
        belowReserve: null, eventIds: ['actual:internet', 'manual:rent'],
      }],
      sourceTotals: {
        actual_transaction: { inflowMinor: 0, outflowMinor: 12_000, netChangeMinor: -12_000, eventCount: 1 },
        manual_commitment: { inflowMinor: 0, outflowMinor: 50_000, netChangeMinor: -50_000, eventCount: 1 },
        confirmed_recurring: { inflowMinor: 0, outflowMinor: 0, netChangeMinor: 0, eventCount: 0 },
        recurring_candidate: { inflowMinor: 0, outflowMinor: Math.abs(recurringMinor), netChangeMinor: recurringMinor, eventCount: selectedRecurring ? 1 : 0 },
        scenario: { inflowMinor: 0, outflowMinor: Math.abs(scenarioMinor), netChangeMinor: scenarioMinor, eventCount: hasScenario ? 1 : 0 },
      },
      assumptions: ['Proyección sintética para E2E.'], warnings: [],
    };
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: {
        asOfDate: '2026-11-01', endDate: '2026-11-30', currency: 'EUR', accountScope: allScope, openingBalanceMinor: 200_000,
        unknownOpeningAccounts: [],
        actualEvents: [{ id: 'actual:internet', date: '2026-11-05', amountMinor: -12_000, source: 'actual_transaction', label: 'Internet', clearedStatus: 'pending' }],
        manualEvents: [{ id: 'manual:rent', date: '2026-11-05', amountMinor: -50_000, source: 'manual_commitment', label: 'Alquiler' }],
        confirmedRecurringEvents: [],
        recurringCandidates: [{
          id: 'rc_aaaaaaaaaaaaaaaaaaaaaaaa', payee: 'Suscripción sintética', occurrenceCount: 4,
          estimatedIntervalDays: 30, estimatedFrequency: 'mensual', meanAbsoluteAmountMinor: 2_000,
          amountDeviationPercent: 0, nextDate: '2026-11-15', upcomingEventsCount: 1,
          signals: ['Cuatro cargos mensuales.'], warnings: ['Candidato estadístico, no confirmado.'],
        }],
        recurringCandidateEvents: [{ id: 'candidate:subscription', candidateId: 'rc_aaaaaaaaaaaaaaaaaaaaaaaa', date: '2026-11-15', amountMinor: -2_000, source: 'recurring_candidate', label: 'Suscripción sintética' }],
        scenarioEvents: hasScenario ? [{ id: 'scenario:unsaved', date: body.scenario.date, amountMinor: scenarioMinor, source: 'scenario', label: body.scenario.label }] : [],
        duplicateCommitmentIds: [], possibleDuplicateCommitments: [],
        projection,
        notes: ['Saldo registrado en el presupuesto. El saldo disponible del banco puede ser distinto.'],
      } }),
    });
  });

  await page.goto('/planning');
  await expect(page.getByRole('heading', { name: 'Planificación', level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Saldo estimado y flujo de caja' })).toBeVisible();
  await page.getByRole('button', { name: 'Calcular flujo de caja' }).click();
  await expect(page.getByText('Saldo final proyectado')).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Estado (confirmado / pendiente / desconocido)' })).toBeVisible();
  await expect(page.getByText('Estimación local', { exact: true })).toBeVisible();
  await expect(page.getByText('Proyección con datos registrados', { exact: true })).toBeVisible();

  const cashPanel = page.locator('article.planning-panel').filter({ has: page.getByRole('heading', { name: 'Saldo estimado y flujo de caja' }) });
  await expect(cashPanel.getByText('Suscripción sintética')).toBeVisible();
  await cashPanel.getByRole('checkbox', { name: 'Incluir Suscripción sintética como hipótesis' }).check();
  await cashPanel.getByRole('button', { name: 'Recalcular con las recurrencias seleccionadas' }).click();
  await expect(cashPanel.getByRole('status')).toContainText('hipótesis seleccionadas');
  await expect(cashPanel.getByText('Con recurrencias hipotéticas', { exact: true })).toBeVisible();
  await expect(cashPanel.getByRole('cell', { name: 'Candidato hipotético' })).toBeVisible();
  await cashPanel.getByLabel('Fecha', { exact: true }).fill('2026-11-05');
  await cashPanel.getByLabel('Importe (EUR)', { exact: true }).fill('12.50');
  await cashPanel.getByLabel('Descripción', { exact: true }).fill('Compra hipotética');
  await cashPanel.getByRole('button', { name: 'Simular sin guardar' }).click();
  await expect(cashPanel.getByRole('status')).toContainText('No se ha guardado ni se ha modificado el presupuesto');
  await expect(cashPanel.getByText('Escenario de gasto o ingreso', { exact: true })).toBeVisible();
  expect(submittedBodies).toHaveLength(3);
  expect(submittedBodies[0]).not.toHaveProperty('scenario');
  expect(submittedBodies[1].recurringCandidateIds).toEqual(['rc_aaaaaaaaaaaaaaaaaaaaaaaa']);
  expect(submittedBodies[2].recurringCandidateIds).toEqual(['rc_aaaaaaaaaaaaaaaaaaaaaaaa']);
  expect(submittedBodies[2].scenario).toMatchObject({ date: '2026-11-05', amountMinor: 1_250, direction: 'expense', label: 'Compra hipotética' });

  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});

test('does not present a projection returned in a different currency from the amount sent', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const reserves: number[] = [];
  let responseCurrency = 'USD';
  await page.route('**/api/v1/cash-flow/project', async route => {
    const body = route.request().postDataJSON() as { reserveMinor: number };
    reserves.push(body.reserveMinor);
    const date = '2027-01-03';
    await route.fulfill({ json: { data: {
      asOfDate: date, endDate: date, currency: responseCurrency, accountScope: allScope, unknownOpeningAccounts: [],
      actualEvents: [], manualEvents: [], scenarioEvents: [], duplicateCommitmentIds: [], possibleDuplicateCommitments: [],
      notes: [], projection: { openingBalanceMinor: 77700, endingBalanceMinor: 77700, minimumProjectedBalanceMinor: 77700,
        reserveMinor: body.reserveMinor, totalInflowMinor: 0, totalOutflowMinor: 0, netChangeMinor: 0,
        warnings: [], assumptions: [], timeline: [], sourceTotals: {} },
    } } });
  });
  await page.goto('/planning');
  const panel = page.locator('#planning-cash-flow');
  const reserve = panel.getByLabel('Reserva mínima opcional (EUR)');
  const calculate = panel.getByRole('button', { name: 'Calcular flujo de caja' });
  await reserve.fill('100');
  await calculate.press('Enter');
  await expect(panel.getByRole('alert')).toContainText('La proyección llegó en una divisa distinta a la del formulario.');
  await expect(panel.getByText('Saldo final proyectado')).toHaveCount(0);
  await expect(panel).not.toContainText('777,00');
  await expect(reserve).toHaveValue('');
  expect(reserves).toEqual([10000]);

  responseCurrency = 'EUR';
  await reserve.fill('80');
  await calculate.press('Enter');
  await expect(panel.getByText('Saldo final proyectado')).toBeVisible();
  await expect(panel.locator('.cash-flow-result-header')).toContainText('EUR');
  await expect(panel.getByText('Saldo final proyectado').locator('+ strong')).toHaveText(/777,00\s*€/u);
  expect(reserves).toEqual([10000, 8000]);
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.commitCount).toBe(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

for (const { currency, amount, reserveMinor, scenarioAmount, scenarioMinor } of [
  { currency: 'EUR', amount: '12,34', reserveMinor: 1234, scenarioAmount: '0,11', scenarioMinor: 11 },
  { currency: 'JPY', amount: '100', reserveMinor: 10000, scenarioAmount: '20', scenarioMinor: 2000 },
]) {
  test('cash-flow sends exact amounts in ' + currency, async ({ page, request }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    if (currency === 'JPY') {
      const preference = await request.put(fixtureApi + '/api/v1/preferences/currency', {
        data: { displayCurrency: currency, accountCurrencyOverrides: {}, exchangeRates: [] },
      });
      expect(preference.ok()).toBe(true);
    }
    const calls: { reserveMinor: number; scenario?: { amountMinor: number } }[] = [];
    await page.route('**/api/v1/cash-flow/project', async route => {
      const body = route.request().postDataJSON();
      calls.push(body);
      const asOfDate = '2027-01-03';
      await route.fulfill({ json: { data: {
        asOfDate, endDate: asOfDate, currency, accountScope: allScope, unknownOpeningAccounts: [],
        actualEvents: [], manualEvents: [], scenarioEvents: [], duplicateCommitmentIds: [], possibleDuplicateCommitments: [],
        notes: [], projection: { openingBalanceMinor: 70700, endingBalanceMinor: 70700, minimumProjectedBalanceMinor: 70700,
          reserveMinor: body.reserveMinor, totalInflowMinor: 0, totalOutflowMinor: 0, netChangeMinor: 0,
          warnings: [], assumptions: [], timeline: [], sourceTotals: {} },
      } } });
    });
    await page.goto('/planning');
    const panel = page.locator('#planning-cash-flow');
    const reserve = panel.getByLabel('Reserva mínima opcional (' + currency + ')', { exact: true });
    const calculate = panel.getByRole('button', { name: 'Calcular flujo de caja' });
    await expect(reserve).toHaveAccessibleDescription(/máximo de dos decimales/u);
    await reserve.fill('12.345');
    await calculate.press('Enter');
    await expect(panel.getByRole('alert')).toContainText('Introduce una reserva válida, con un máximo de dos decimales.');
    await expect(reserve).toHaveValue('12.345');
    await reserve.fill('1e');
    await calculate.press('Enter');
    await expect(panel.getByRole('alert')).toContainText('Introduce una reserva válida');
    await expect(reserve).toHaveValue('1e');
    expect(calls).toHaveLength(0);

    await reserve.fill(amount);
    await calculate.press('Enter');
    await expect(panel.getByText('Saldo final proyectado')).toBeVisible();
    if (currency === 'JPY') await expect(panel.locator('.cash-flow-reserve')).toContainText(/100\s*(JPY|¥)/u);
    expect(calls[0]).toMatchObject({ reserveMinor });

    const scenario = panel.getByRole('region', { name: 'Simular un cobro o un pago' });
    await scenario.getByLabel('Fecha').fill('2027-01-03');
    const field = scenario.getByLabel('Importe (' + currency + ')', { exact: true });
    const simulate = scenario.getByRole('button', { name: 'Simular sin guardar' });
    await field.fill('12.345');
    await simulate.press('Enter');
    await expect(panel.getByRole('alert')).toContainText('Introduce un importe del escenario mayor que cero, con un máximo de dos decimales.');
    await expect(field).toHaveValue('12.345');
    await expect(panel.getByText('Saldo final proyectado')).toBeVisible();
    expect(calls).toHaveLength(1);
    await field.fill(scenarioAmount);
    await simulate.press('Enter');
    await expect.poll(() => calls[1]).toMatchObject({ reserveMinor, scenario: { amountMinor: scenarioMinor } });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}

test('keeps the previous projection separate until an explicit horizon update', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const calls: { horizonDays: number; reserveMinor: number; recurringCandidateIds: string[]; scenario?: { date: string; amountMinor: number } }[] = [];
  let releaseRefresh: () => void = () => undefined;
  const refresh = new Promise<void>(resolve => { releaseRefresh = resolve; });
  await page.route('**/api/v1/cash-flow/project', async route => {
    const body = route.request().postDataJSON() as typeof calls[number];
    calls.push(body);
    if (calls.length === 2) await refresh;
    const dates = { asOfDate: '2027-01-01', endDate: body.horizonDays === 7 ? '2027-01-07' : '2027-03-31' };
    await route.fulfill({ json: { data: {
      ...dates, currency: 'EUR', accountScope: allScope, unknownOpeningAccounts: [], actualEvents: [], manualEvents: [], scenarioEvents: [],
      duplicateCommitmentIds: [], possibleDuplicateCommitments: [], notes: [],
      recurringCandidates: [{ id: 'candidate', payee: 'Suscripción sintética', occurrenceCount: 4, upcomingEventsCount: 1, warnings: [] }],
      projection: { ...dates, openingBalanceMinor: 70700, endingBalanceMinor: 70700, minimumProjectedBalanceMinor: 70700,
        reserveMinor: body.reserveMinor, totalInflowMinor: 0, totalOutflowMinor: 0, netChangeMinor: 0,
        warnings: [], assumptions: [], timeline: [], sourceTotals: {} },
    } } });
  });

  await page.goto('/planning');
  const panel = page.locator('#planning-cash-flow');
  const horizon = panel.getByLabel('Horizonte');
  const calculate = panel.getByRole('button', { name: 'Calcular flujo de caja' });
  const candidate = panel.getByRole('checkbox', { name: 'Incluir Suscripción sintética como hipótesis' });
  const simulate = panel.getByRole('button', { name: 'Simular sin guardar' });
  const date = panel.getByLabel('Fecha', { exact: true });
  const amount = panel.getByLabel('Importe (EUR)', { exact: true });
  const dates = panel.locator('.cash-flow-result-header');
  await horizon.selectOption('90');
  await panel.getByLabel('Reserva mínima opcional (EUR)').fill('10');
  await calculate.press('Enter');
  await expect(dates).toContainText('2027-03-31');
  await candidate.check();
  await date.fill('2027-02-10');
  await amount.fill('8');

  await horizon.selectOption('7');
  await expect(horizon).toHaveAccessibleDescription(/Ves el cálculo anterior/u);
  await expect(dates).toContainText('2027-03-31');
  await expect(simulate).toBeDisabled();
  await expect(date).toBeDisabled();
  await expect(candidate).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Recalcular con las recurrencias seleccionadas' })).toBeDisabled();
  expect(calls).toHaveLength(1);
  try {
    await calculate.press('Enter');
    await expect.poll(() => calls[1]).toEqual({ horizonDays: 7, reserveMinor: 1000, recurringCandidateIds: [] });
    await expect(simulate).toBeDisabled();
    await expect(dates).toContainText('2027-03-31');
  } finally {
    releaseRefresh();
  }
  await expect(date).toHaveAttribute('max', '2027-01-07');
  await expect(date).toHaveValue('2027-02-10');
  await expect(amount).toHaveValue('8');
  await expect(candidate).not.toBeChecked();
  await expect(simulate).toBeEnabled();
  await simulate.press('Enter');
  await expect(panel.getByRole('alert')).toContainText('Elige una fecha del escenario dentro de la proyección calculada.');
  expect(calls).toHaveLength(2);
  await date.fill('2027-01-07');
  await simulate.press('Enter');
  await expect.poll(() => calls[2]).toMatchObject({ horizonDays: 7, scenario: { date: '2027-01-07', amountMinor: 800 } });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});

test('labels the last cash projection and its applied reserve when a recalculation fails', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 850 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const calls: { method: string; reserveMinor: number }[] = [];
  await page.route('**/api/v1/cash-flow/project', async route => {
    const { reserveMinor } = route.request().postDataJSON() as { reserveMinor: number };
    calls.push({ method: route.request().method(), reserveMinor });
    if (calls.length === 2) {
      return route.fulfill({ status: 503, json: { error: { message: 'No se pudo recalcular el flujo de caja.' } } });
    }
    const balance = calls.length === 1 ? 25000 : 28000;
    const dates = { asOfDate: '2027-01-01', endDate: '2027-01-30' };
    return route.fulfill({ json: { data: {
      ...dates, currency: 'EUR', accountScope: allScope, unknownOpeningAccounts: [], actualEvents: [], manualEvents: [], scenarioEvents: [],
      duplicateCommitmentIds: [], possibleDuplicateCommitments: [], notes: [],
      projection: { ...dates, openingBalanceMinor: 28000, endingBalanceMinor: balance, minimumProjectedBalanceMinor: balance,
        minimumBalanceDate: dates.endDate, reserveMinor, totalInflowMinor: 0, totalOutflowMinor: 0, netChangeMinor: 0,
        warnings: [], assumptions: [], timeline: [], sourceTotals: {} },
    } } });
  });
  await page.goto('/planning');
  const panel = page.locator('#planning-cash-flow');
  const reserve = panel.getByLabel('Reserva mínima opcional (EUR)');
  const calculate = panel.getByRole('button', { name: 'Calcular flujo de caja' });
  const applied = panel.locator('.cash-flow-reserve');
  const previous = panel.getByText('Último cálculo disponible.', { exact: true });
  const editHint = panel.getByText('El valor del formulario aún no se ha aplicado.', { exact: false });

  await reserve.fill('100');
  await calculate.press('Enter');
  await expect(applied).toContainText(/Reserva aplicada a esta proyección: 100,00\s*€/u);
  await expect(previous).toHaveCount(0);
  await expect(editHint).toHaveCount(0);
  await reserve.fill('100,00');
  await expect(editHint).toHaveCount(0);
  await reserve.fill('270');
  await expect(editHint).toBeVisible();
  expect(calls).toEqual([{ method: 'POST', reserveMinor: 10000 }]);

  await calculate.press('Enter');
  await expect(panel.getByRole('alert')).toContainText('No se pudo recalcular el flujo de caja.');
  await expect(previous).toBeVisible();
  await expect(applied).toContainText(/100,00\s*€/u);
  await expect(reserve).toHaveValue('270');
  await expect(panel.getByText('Saldo final proyectado').locator('+ strong')).toHaveText(/250,00\s*€/u);
  expect(calls).toEqual([{ method: 'POST', reserveMinor: 10000 }, { method: 'POST', reserveMinor: 27000 }]);

  await calculate.press('Enter');
  await expect(applied).toContainText(/270,00\s*€/u);
  await expect(panel.getByText('Saldo final proyectado').locator('+ strong')).toHaveText(/280,00\s*€/u);
  await expect(previous).toHaveCount(0);
  await expect(editHint).toHaveCount(0);
  expect(calls).toEqual([{ method: 'POST', reserveMinor: 10000 }, { method: 'POST', reserveMinor: 27000 }, { method: 'POST', reserveMinor: 27000 }]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});

test('keeps the six planning jumps at the shared target size and keyboard operable', async ({ page }) => {
  for (const [width, colorScheme] of [[320, 'dark'], [390, 'light'], [1340, 'dark']] as const) {
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/planning');
    const navigation = page.getByRole('navigation', { name: 'En esta página' });
    const links = navigation.getByRole('link');
    await expect(links).toHaveText(['Flujo de caja', 'Ahorrar', 'Sugerencias', 'Deudas', 'Ingresos extra', 'Conversación salarial']);
    const hitTargets = await links.evaluateAll(items => items.map(link => {
      const bounds = link.getBoundingClientRect();
      return bounds.width >= 44 && bounds.height >= 44 &&
        document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 42)?.closest('a') === link;
    }));
    expect(hitTargets).toEqual([true, true, true, true, true, true]);
    const jump = navigation.getByRole('link', { name: 'Flujo de caja', exact: true });
    await jump.focus();
    await expect(jump).toBeFocused();
    expect(await jump.evaluate(element => getComputedStyle(element).outlineStyle)).not.toBe('none');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#planning-cash-flow$/u);
    await expect(page.locator('#planning-cash-flow')).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});


test('reserve conclusions are limited to included movements and associated with calculation warnings', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 667 });
  const dates = { asOfDate: '2027-01-01', startDate: '2027-01-01', endDate: '2027-01-30' };
  const omitted = '1 compromiso(s) activos no se han convertido a la divisa de análisis por falta de tasa local fechada: Pago externo.';
  const scenarios = [
    { mode: 'light', minimum: 10000, warnings: [omitted], breach: null },
    { mode: 'dark', minimum: 10000, warnings: [], breach: null },
    { mode: 'dark', minimum: -1000, warnings: [omitted], breach: '2027-01-03' },
  ] as const;
  let index = 0;
  const calls: string[] = [];
  page.on('request', entry => {
    const path = new URL(entry.url()).pathname;
    if (path.startsWith('/api/') && entry.method() !== 'GET') calls.push(entry.method() + ' ' + path);
  });
  await page.route('**/api/v1/cash-flow/project', async route => {
    const scenario = scenarios[index]!;
    expect(route.request().postDataJSON()).toMatchObject({ horizonDays: 30, reserveMinor: 8000 });
    const delta = scenario.minimum - 10000;
    await route.fulfill({ json: { data: {
      ...dates, currency: 'EUR', accountScope: allScope, unknownOpeningAccounts: [], actualEvents: [], manualEvents: [],
      confirmedRecurringEvents: [], recurringCandidates: [], recurringCandidateEvents: [],
      duplicateCommitmentIds: [], possibleDuplicateCommitments: [], notes: [], scenarioEvents: [],
      projection: { ...dates, openingBalanceMinor: 10000, endingBalanceMinor: scenario.minimum,
        minimumProjectedBalanceMinor: scenario.minimum, minimumBalanceDate: scenario.breach ?? dates.asOfDate,
        reserveMinor: 8000, firstReserveBreachDate: scenario.breach, firstDeficitDate: scenario.breach,
        totalInflowMinor: 0, totalOutflowMinor: -delta, netChangeMinor: delta,
        warnings: scenario.warnings, assumptions: [], timeline: [], sourceTotals: {} },
    } } });
  });
  await page.goto('/planning');
  const panel = page.locator('#planning-cash-flow');
  const reserve = panel.getByLabel('Reserva mínima opcional (EUR)');
  const calculate = panel.getByRole('button', { name: 'Calcular flujo de caja' });
  const applied = panel.locator('.cash-flow-reserve');
  const warningLink = panel.getByRole('link', { name: 'Revisar avisos del cálculo' });
  const warnings = panel.getByRole('region', { name: 'Avisos del cálculo' });
  await reserve.fill('80');
  for (const [position, scenario] of scenarios.entries()) {
    index = position;
    await page.emulateMedia({ colorScheme: scenario.mode, reducedMotion: 'reduce' });
    await calculate.press('Enter');
    await expect(applied).toContainText(/80,00\s*€/u);
    await expect(applied).toContainText('La reserva solo se evalúa con los movimientos incluidos en este cálculo.');
    if (scenario.breach) {
      await expect(panel.getByText('El saldo caería por debajo de la reserva el 2027-01-03.')).toBeVisible();
      await expect(panel.getByText('El saldo proyectado sería negativo por primera vez el 2027-01-03.')).toBeVisible();
      await expect(applied).not.toContainText('no cae por debajo');
    } else {
      await expect(applied).toContainText('En esos movimientos, el saldo proyectado no cae por debajo de la reserva.');
      await expect(panel.getByText('Por debajo de la reserva', { exact: true })).toHaveCount(0);
    }
    if (scenario.warnings.length) {
      await expect(applied).toContainText('Revisar avisos del cálculo');
      await warningLink.press('Enter');
      await expect(warnings).toBeFocused();
      await expect(warnings.getByText(omitted, { exact: true })).toBeVisible();
      await expect(panel.getByText(omitted, { exact: true })).toHaveCount(1);
    } else {
      await expect(warningLink).toHaveCount(0);
      await expect(warnings).toHaveCount(0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  expect(calls).toEqual(Array(3).fill('POST /api/v1/cash-flow/project'));
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});
