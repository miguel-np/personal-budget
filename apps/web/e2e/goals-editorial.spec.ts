import { expect, test } from '@playwright/test';

test.use({ timezoneId: 'UTC' });
const fixture = 'http://127.0.0.1:3000';
const sampleGoal = {
  id: 'editorial-goal', name: 'Fondo de estudio', targetAmountMinor: 10_000, initialAmountMinor: 2_500,
  monthlyContributionMinor: 1_000, targetDate: '2099-12-01', monthlyIncomeMinor: 100_000, monthlyExpenseMinor: 40_000,
  currency: 'EUR', scope: { mode: 'all', accountIds: [] }, status: 'active', scopeMatches: true, currencyMatches: true,
  updatedAt: '2026-10-01', planningWarnings: [],
  projection: {
    progressPercent: 25, projectedProgressPercent: 75, projectedBalanceMinor: 7_500, targetAmountMinor: 10_000,
    requiredMonthlyContributionMinor: 1_500, achievableUnderCashFlow: true, goalReachedInitially: false,
    estimatedCompletionDate: null, targetDate: '2099-12-01', months: 5, maximumAchievableBalanceMinor: 10_000,
    warnings: [], assumptions: ['Historial local'], monthlyProjection: [],
  },
};
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('recorded savings and estimated savings are distinct, including when filtering', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const calls: string[] = [];
  page.on('request', (entry) => {
    const path = new URL(entry.url()).pathname;
    if (path.startsWith('/api/v1/planning')) calls.push(entry.method() + ' ' + path);
  });
  await page.route(/\/api\/v1\/planning\?month=/, async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.goals = [{ ...sampleGoal, projection: { ...sampleGoal.projection, warnings: ['El cálculo usa estimaciones de ingresos.'] } }];
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/goals');
  const goal = page.locator('.goal-card').filter({ hasText: 'Fondo de estudio' });
  const metrics = goal.locator('.goal-primary-metrics');
  await expect(metrics.locator('dt')).toHaveText(['Ahorro inicial registrado', 'Aportación prevista al mes', /Estimación para .*dic 2099/u]);
  await expect(metrics.locator('dd')).toHaveText([/25,00\s*€/u, /10,00\s*€/u, /75,00\s*€/u]);
  await expect(goal.getByText(/Faltarían 25,00\s*€/u)).toBeVisible();
  await expect(goal.getByText('El cálculo usa estimaciones de ingresos.')).toBeVisible();
  const details = goal.getByText('Ver evolución mensual y supuestos', { exact: true });
  const initialCalls = calls.length;
  await expect(goal.getByRole('progressbar')).toHaveCount(0);
  await expect(goal.getByRole('button', { name: 'Editar', exact: true })).toBeVisible();
  await details.press('Enter');
  await expect(details).toBeFocused();
  expect(await details.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe('solid');
  expect(await details.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await expect(goal.getByRole('button', { name: 'Comparar escenario' })).toBeVisible();
  await expect(goal.getByRole('progressbar', { name: 'Ahorro inicial registrado para Fondo de estudio' })).toHaveAttribute('value', '25');
  await expect(goal.getByRole('progressbar', { name: 'Progreso estimado para Fondo de estudio' })).toHaveAttribute('value', '75');
  await expect(goal.getByText('75 %', { exact: false })).toBeVisible();
  await expect(goal.getByText('Objetivo alcanzado', { exact: true })).toHaveCount(0);
  await details.press('Space');
  await expect(goal.getByRole('progressbar')).toHaveCount(0);
  expect(calls).toHaveLength(initialCalls);
  for (const width of [320, 768, 1280]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'no-preference' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await details.press('Space');
      await expect(goal.locator('.goal-projection-details')).toHaveCSS('animation-name', 'goal-detail-reveal');
      await expect(goal.getByRole('button', { name: 'Comparar escenario' })).toBeVisible();
      await expect(goal.getByRole('progressbar').first()).toHaveAttribute('value', '25');
      await expect(goal.getByRole('progressbar').last()).toHaveAttribute('value', '75');
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await expect(goal.locator('.goal-projection-details')).toHaveCSS('animation-name', 'none');
      await expect(details).toBeFocused();
      await expect(goal.getByRole('progressbar', { name: 'Ahorro inicial registrado para Fondo de estudio' })).toHaveAttribute('value', '25');
      await expect(goal.getByRole('progressbar', { name: 'Progreso estimado para Fondo de estudio' })).toHaveAttribute('value', '75');
      await expect(metrics.locator('dd')).toHaveText([/25,00\s*€/u, /10,00\s*€/u, /75,00\s*€/u]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await details.press('Space');
      await expect(goal.getByRole('progressbar')).toHaveCount(0);
    }
  }
  expect(calls).toHaveLength(initialCalls);
  await page.getByLabel('Estado del objetivo').selectOption('paused');
  await expect(page.getByText('No hay objetivos con ese estado.')).toBeVisible();
  await page.getByLabel('Estado del objetivo').selectOption('all');
  await goal.getByRole('button', { name: 'Editar' }).click();
  await expect(page.getByRole('textbox', { name: 'Nombre del objetivo' })).toBeFocused();
  await page.getByRole('button', { name: 'Cancelar edición' }).click();
  await expect(page.getByRole('heading', { name: 'Tus objetivos (1)' })).toBeFocused();
});

test('paused and incompatible goals keep recorded amounts without a projected zero', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.route(/\/api\/v1\/planning\?month=/u, async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.goals = [
      { ...sampleGoal, name: 'Objetivo en pausa', status: 'paused', projection: null },
      { ...sampleGoal, id: 'mismatch', name: 'Objetivo con cuentas o divisa distintas', scopeMatches: false, currencyMatches: false, projection: null,
        planningWarnings: ['El ámbito de cuentas guardado ha cambiado.', 'La divisa de análisis ha cambiado.'] },
      { ...sampleGoal, id: 'reached', name: 'Objetivo ya alcanzado', initialAmountMinor: 10_000,
        projection: { ...sampleGoal.projection, progressPercent: 100, goalReachedInitially: true, projectedBalanceMinor: 10_000, projectedProgressPercent: 100 } },
    ];
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/goals');
  const card = (name: string) => page.locator('.goal-card').filter({
    has: page.getByRole('heading', { name, exact: true }),
  });
  for (const name of ['Objetivo en pausa', 'Objetivo con cuentas o divisa distintas']) {
    const goal = card(name);
    await expect(goal.locator('.goal-primary-metrics dd')).toHaveText([/25,00\s*€/u, /10,00\s*€/u, 'Sin proyección']);
    await expect(goal.getByText(/No se genera una proyección/u)).toBeVisible();
    await goal.getByText('Ver progreso registrado', { exact: true }).press('Enter');
    await expect(goal.getByRole('progressbar')).toHaveCount(1);
    await expect(goal.getByRole('button', { name: 'Comparar escenario' })).toHaveCount(0);
  }
  await expect(card('Objetivo con cuentas o divisa distintas').getByRole('alert')).toContainText('No se convierte el importe automáticamente');
  const reached = card('Objetivo ya alcanzado');
  await expect(reached.getByText('El saldo inicial ya alcanza el objetivo.')).toBeVisible();
  await expect(reached.getByText(/Faltarían/u)).toHaveCount(0);
});

test('a goal scenario opened from a direct link never changes the saved goal', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  const linkedGoal = {
    ...sampleGoal, id: '36ed28bf-1203-45a6-a67f-9fbe09ac1033',
    projection: { ...sampleGoal.projection, currency: 'EUR', isEstimate: true },
  };
  const requested: string[] = [];
  let simulation: unknown;
  page.on('request', (entry) => {
    const path = new URL(entry.url()).pathname;
    if (path.startsWith('/api/') && entry.method() !== 'GET') requested.push(entry.method() + ' ' + path);
  });
  await page.route(/\/api\/v1\/planning\?month=/u, async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.goals = [linkedGoal];
    await route.fulfill({ response, json: payload });
  });
  const scenarioPath = '/api/v1/planning/goals/' + linkedGoal.id + '/simulate';
  await page.route('**' + scenarioPath, (route) => {
    simulation = route.request().postDataJSON();
    return route.fulfill({ json: { data: { saved: false, label: 'Escenario sintético', inputs: simulation,
      projection: { ...linkedGoal.projection, projectedBalanceMinor: 9_750 } } } });
  });

  await page.goto('/goals#escenario-' + linkedGoal.id);
  const card = page.locator('.goal-card').filter({ has: page.getByRole('heading', { name: sampleGoal.name, exact: true }) });
  const scenario = card.getByRole('region', { name: 'Comparar otro escenario de ' + sampleGoal.name });
  await expect(scenario.getByRole('heading')).toBeFocused();
  expect(requested).toEqual([]);
  const contribution = scenario.getByRole('textbox', { name: 'Aportación mensual (EUR)', exact: true });
  await contribution.fill('15,50');
  await scenario.getByRole('button', { name: 'Comparar escenario' }).press('Enter');
  await expect(scenario.getByRole('status')).toContainText('No se ha guardado ni cambiado el objetivo.');
  await expect(scenario.getByText('Escenario sin guardar', { exact: true })).toBeVisible();
  expect(simulation).toEqual({ monthlyContributionMinor: 1_550, monthlyIncomeMinor: 100_000, monthlyExpenseMinor: 40_000 });
  await expect(card.locator('.goal-primary-metrics dd')).toHaveText([/25,00\s*€/u, /10,00\s*€/u, /75,00\s*€/u]);
  expect(requested).toEqual(['POST ' + scenarioPath]);
});

test('a failed save keeps the complete draft and names the error in the form', async ({ page }) => {
  await page.goto('/goals');
  await page.getByText('Crear objetivo de ahorro', { exact: true }).click();
  const editor = page.locator('.goals-form-panel').first();
  const name = editor.getByRole('textbox', { name: 'Nombre del objetivo' });
  const amount = editor.getByRole('textbox', { name: /Cantidad objetivo/ });
  await name.fill('Viaje de estudio');
  await amount.fill('750,25');
  await editor.getByText('Ingresos y gastos supuestos (opcional)', { exact: true }).click();
  await editor.getByRole('textbox', { name: /Ingreso mensual supuesto/ }).fill('1270,5');
  let submitted: Record<string, unknown> | undefined;
  await page.route('**/api/v1/planning/goals', async (route) => {
    submitted = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({ status: 503, json: { error: { message: 'No se pudo guardar el objetivo.' } } });
  });
  await editor.getByRole('button', { name: 'Crear objetivo', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('No se pudo guardar el objetivo.');
  await expect(amount).toHaveValue('750,25');
  await expect(name).toHaveValue('Viaje de estudio');
  expect(submitted).toMatchObject({ name: 'Viaje de estudio', targetAmountMinor: 75025, monthlyIncomeMinor: 127050 });
});

test('switching months does not mislabel old entries, and the calendar scrolls locally', async ({ page }) => {
  const request = /\/api\/v1\/planning\?month=/;
  let previousMonth = '';
  let fail = true;
  const calls: string[] = [];
  const writes: string[] = [];
  page.on('request', entry => {
    if (new URL(entry.url()).pathname.startsWith('/api/v1/planning') && entry.method() !== 'GET') writes.push(entry.method());
  });
  await page.route(request, async (route) => {
    const month = new URL(route.request().url()).searchParams.get('month')!;
    calls.push(month);
    if (!previousMonth) previousMonth = month;
    if (month !== previousMonth && fail) {
      await route.fulfill({ status: 503, json: { error: { message: 'Agenda no disponible.' } } });
      return;
    }
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.calendarItems = [{
      id: month, title: month === previousMonth ? 'Cargo del mes original' : 'Cargo del mes elegido',
      date: month + '-06', amountMinor: 3450, currency: 'GBP', source: 'actual_transaction',
      direction: 'expense', frequency: 'once', status: 'active',
    }];
    await route.fulfill({ response, json: payload });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('/goals');
  const charge = page.locator('.agenda-item').filter({ hasText: 'Cargo del mes original' });
  await expect(charge).toContainText(/GBP|£/);
  await page.getByText('Crear objetivo de ahorro', { exact: true }).press('Enter');
  const draft = page.getByRole('textbox', { name: 'Nombre del objetivo' });
  await draft.fill('Borrador conservado');
  const targetMonth = (previousMonth === '2030-10' ? '2030-11' : '2030-10');
  const agenda = page.getByRole('region', { name: 'Compromisos y próximos movimientos' });
  const monthInput = agenda.getByLabel('Mes', { exact: true });
  await monthInput.fill(targetMonth);
  const retry = agenda.getByRole('button', { name: 'Reintentar agenda' });
  await expect(retry).toBeVisible();
  await expect(agenda.getByRole('alert')).toContainText('Agenda no disponible.');
  await expect(page.getByRole('button', { name: 'Reintentar planificación' })).toHaveCount(0);
  await expect(charge).toHaveCount(0);
  await expect(monthInput).toBeFocused();
  expect(calls).toEqual([previousMonth, targetMonth]);
  fail = false;
  await retry.press('Enter');
  await expect(page.getByText('Cargo del mes elegido')).toBeVisible();
  await expect(agenda.getByRole('heading', { name: 'Compromisos y próximos movimientos' })).toBeFocused();
  await expect(draft).toHaveValue('Borrador conservado');
  expect(calls).toEqual([previousMonth, targetMonth, targetMonth]);
  expect(writes).toEqual([]);
  await page.getByRole('button', { name: 'Calendario mensual' }).click();
  const calendar = page.getByRole('region', { name: /^Calendario de/ });
  await expect(calendar).toContainText('Cargo del mes elegido');
  await calendar.focus();
  await expect(calendar).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(await calendar.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
});


test('keeps the general retry for initial and changed account scope failures', async ({ page }) => {
  let fail = true;
  await page.route(/\/api\/v1\/planning\?month=/, route => fail
    ? route.fulfill({ status: 503, json: { error: { message: 'Planificación sintética no disponible.' } } })
    : route.continue());
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/goals');
  const retry = page.getByRole('button', { name: 'Reintentar planificación' });
  const agendaRetry = page.getByRole('button', { name: 'Reintentar agenda' });
  await expect(retry).toBeVisible();
  await expect(agendaRetry).toHaveCount(0);
  fail = false;
  await retry.press('Enter');
  const agenda = page.getByRole('region', { name: 'Compromisos y próximos movimientos' });
  await expect(agenda).toBeVisible();
  await expect(retry).toHaveCount(0);

  const month = agenda.getByLabel('Mes', { exact: true });
  await month.fill('2030-10');
  await expect(agenda.getByRole('heading', { name: 'octubre de 2030' })).toBeVisible();
  await expect(agenda.getByLabel('Elementos de agenda para octubre de 2030')).toBeVisible();
  fail = true;
  await page.getByLabel('Seleccionar cuentas').check();
  await page.getByRole('group', { name: 'Cuentas seleccionadas para análisis' }).getByRole('checkbox', { name: 'Cuenta sintética secundaria' }).check();
  await page.getByRole('button', { name: 'Guardar ámbito' }).click();
  await expect(retry).toBeVisible();
  await expect(agendaRetry).toHaveCount(0);
  await expect(agenda.getByLabel('Elementos de agenda para octubre de 2030')).toHaveCount(0);
  await expect(page.getByText('El ámbito ha cambiado.', { exact: false })).toBeVisible();
  fail = false;
  await retry.press('Enter');
  await expect(agenda.getByLabel('Elementos de agenda para octubre de 2030')).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test('changing goal editors keeps drafts until an explicit, read-only discard', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const writes: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.route(/\/api\/v1\/planning\?month=/u, async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.goals = [sampleGoal, { ...sampleGoal, id: 'editorial-other', name: 'Fondo de mudanza' }];
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/goals');
  const edit = (name: string) => page.locator('.goal-card').filter({ hasText: name }).getByRole('button', { name: 'Editar' });
  const study = edit('Fondo de estudio');
  const move = edit('Fondo de mudanza');
  const create = page.getByRole('button', { name: 'Nuevo objetivo' });
  const dialog = page.getByRole('alertdialog', { name: '¿Descartar los cambios del objetivo?' });
  const field = page.getByRole('textbox', { name: 'Nombre del objetivo' });
  await study.press('Enter');
  await field.fill('Cambio sin guardar');
  await study.press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Cambio sin guardar');
  await expect(dialog).toHaveCount(0);

  await create.press('Enter');
  const cancel = dialog.getByRole('button', { name: 'Cancelar' });
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(create).toBeFocused();
  await expect(field).toHaveValue('Cambio sin guardar');

  await move.press('Enter');
  await cancel.press('Enter');
  await expect(move).toBeFocused();
  await expect(field).toHaveValue('Cambio sin guardar');
  await move.press('Enter');
  await dialog.getByRole('button', { name: 'Descartar cambios' }).press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Fondo de mudanza');

  await field.fill('Edición temporal');
  await field.fill('Fondo de mudanza');
  await create.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await field.fill('Borrador nuevo');
  await create.press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Borrador nuevo');

  await study.press('Enter');
  await dialog.getByRole('button', { name: 'Descartar cambios' }).press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Fondo de estudio');
  await field.fill('Otra edición sin guardar');
  await create.press('Enter');
  await dialog.getByRole('button', { name: 'Descartar cambios' }).press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('switching commitment editors never replaces an unsaved draft without consent', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const writes: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
  });
  const sampleCommitment = {
    title: 'Seguro del hogar', amountMinor: 36_000, date: '2099-12-01', direction: 'expense',
    frequency: 'yearly', notes: 'Anotado', status: 'active', currency: 'EUR', scopeMatches: true, currencyMatches: true,
  };
  await page.route(/\/api\/v1\/planning\?month=/u, async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.commitments = [
      { ...sampleCommitment, id: 'editorial-insurance' },
      { ...sampleCommitment, id: 'editorial-tax', title: 'Impuesto municipal' },
    ];
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/goals');
  const edit = (name: string) => page.locator('.commitment-card')
    .filter({ has: page.getByRole('heading', { name, exact: true }) }).getByRole('button', { name: 'Editar', exact: true });
  const insurance = edit('Seguro del hogar');
  const tax = edit('Impuesto municipal');
  const field = page.getByRole('textbox', { name: 'Concepto', exact: true });
  const dialog = page.getByRole('alertdialog', { name: '¿Descartar los cambios del compromiso?' });
  const cancel = dialog.getByRole('button', { name: 'Cancelar', exact: true });
  const accept = dialog.getByRole('button', { name: 'Descartar cambios' });
  const endEdit = page.getByRole('button', { name: 'Cancelar edición', exact: true });
  const create = page.getByText('Añadir compromiso futuro', { exact: true });

  await insurance.press('Enter');
  await expect(field).toBeFocused();
  await field.fill('Seguro revisado sin guardar');
  await page.getByText('Editar compromiso', { exact: true }).press('Enter');
  await expect(field).toBeHidden();
  await insurance.press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Seguro revisado sin guardar');
  await expect(dialog).toHaveCount(0);

  await tax.press('Enter');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(tax).toBeFocused();
  await expect(field).toHaveValue('Seguro revisado sin guardar');

  await endEdit.press('Enter');
  await cancel.press('Enter');
  await expect(endEdit).toBeFocused();
  await expect(field).toHaveValue('Seguro revisado sin guardar');

  await tax.press('Enter');
  await accept.press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Impuesto municipal');
  await endEdit.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Compromisos guardados (2)' })).toBeFocused();

  await create.press('Enter');
  await field.fill('Nuevo compromiso sin guardar');
  await insurance.press('Enter');
  await cancel.press('Enter');
  await expect(insurance).toBeFocused();
  await expect(field).toHaveValue('Nuevo compromiso sin guardar');
  await insurance.press('Enter');
  await accept.press('Enter');
  await expect(field).toHaveValue('Seguro del hogar');
  await field.fill('Otro borrador');
  await endEdit.press('Enter');
  await accept.press('Enter');
  await expect(page.getByRole('heading', { name: 'Compromisos guardados (2)' })).toBeFocused();
  await create.press('Enter');
  await expect(field).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Descartar borrador' })).toHaveCount(0);
  await field.fill('Borrador nuevo para descartar');
  const discardNew = page.getByRole('button', { name: 'Descartar borrador' });
  await discardNew.press('Enter');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(discardNew).toBeFocused();
  await expect(field).toHaveValue('Borrador nuevo para descartar');
  await discardNew.press('Enter');
  await accept.press('Enter');
  await expect(page.getByRole('heading', { name: 'Compromisos guardados (2)' })).toBeFocused();
  await create.press('Enter');
  await expect(field).toHaveValue('');
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
