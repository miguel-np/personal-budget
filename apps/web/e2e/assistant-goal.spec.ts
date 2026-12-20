import { expect, test } from '@playwright/test';

const targetId = 'c1102def-0123-41cd-81ef-0123456789ab';
const otherId = 'c2202def-0123-41cd-81ef-0123456789ab';
const targetLink = '/goals#escenario-' + targetId;
const goal = {
  id: targetId, name: 'Viaje', status: 'active', scopeMatches: true, currencyMatches: true,
  currency: 'EUR', targetAmountMinor: 50000, initialAmountMinor: 10000, monthlyContributionMinor: 5000,
  monthlyIncomeMinor: 0, monthlyExpenseMinor: 0, targetDate: '2027-10-15', planningWarnings: [],
  projection: { isEstimate: true, currency: 'EUR', asOfDate: '2027-01-15', projectedBalanceMinor: 42500,
    requiredMonthlyContributionMinor: 6500, goalReachedInitially: false, assumptions: ['Historial local'], warnings: [],
    progressPercent: 20, projectedProgressPercent: 85, targetAmountMinor: 50000,
    maximumAchievableBalanceMinor: 50000, months: 9, monthlyProjection: [] },
};
function planning(goals: readonly unknown[]) {
  return {
    currency: 'EUR', accountScope: { label: 'Cuenta corriente' }, goals, commitments: [], calendarItems: [], warnings: [], notes: [],
    history: { startDate: '2026-01-01', endDate: '2026-12-31', monthlyIncomeMinor: 0, monthlyExpenseMinor: 0, emptyMonths: 12 },
  };
}

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('reviews a compatible goal without changing it and separates registered from estimated savings', async ({ page }) => {
  const calls: string[] = [];
  await page.route('**/api/v1/planning?month=*', async (route) => {
    calls.push(route.request().method());
    await route.fulfill({ json: { data: planning([
      goal, { ...goal, id: otherId, name: 'Mudanza' },
      { ...goal, id: 'paused', name: 'Pausado', status: 'paused' },
      { ...goal, id: 'outside', name: 'Fuera del ámbito', scopeMatches: false },
    ]) } });
  });
  await page.route('**/api/v1/planning/goals/**', async (route) => {
    calls.push(route.request().method());
    await route.abort();
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar un objetivo de ahorro' });
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
  await page.getByText('Planificar mi dinero', { exact: true }).press('Enter');
  await page.getByRole('link', { name: 'Revisar objetivo', exact: true }).press('Enter');
  await expect(panel.getByRole('heading', { name: 'Revisar un objetivo de ahorro' })).toBeFocused();
  expect(calls).toEqual([]);
  await panel.getByRole('button', { name: 'Consultar objetivos' }).press('Enter');
  const select = panel.getByRole('combobox', { name: 'Objetivo a revisar' });
  await expect(select.getByRole('option')).toHaveText(['Elige un objetivo', 'Viaje', 'Mudanza']);
  const allGoals = panel.getByRole('link', { name: 'Revisar todos los objetivos' });
  await expect(select).toHaveAccessibleDescription('Solo aparecen objetivos activos con una estimación para las cuentas y la divisa actuales.');
  await expect(allGoals).toHaveAttribute('href', '/goals');
  await select.selectOption(targetId);
  await expect(allGoals).toBeVisible();
  await expect(panel.getByText('Pausado', { exact: true })).toHaveCount(0);
  await expect(panel.getByText('Fuera del ámbito', { exact: true })).toHaveCount(0);
  await expect(panel.getByText('Ahorro inicial registrado')).toBeVisible();
  await expect(panel.getByText('Ahorro estimado para la fecha objetivo')).toBeVisible();
  await expect(panel).toContainText('Cuenta corriente');
  const scenarioLink = panel.getByRole('link', { name: 'Comparar otro escenario de Viaje' });
  await expect(scenarioLink).toHaveAttribute('href', targetLink);
  expect(calls).toEqual(['GET']);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await scenarioLink.press('Enter');
  await expect(page).toHaveURL(new RegExp(targetLink + '$'));
  const scenarioHeading = page.getByRole('heading', { name: 'Comparar otro escenario de Viaje' });
  await expect(scenarioHeading).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox', { name: 'Aportación mensual (EUR)', exact: true })).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Comparar otro escenario de Mudanza' })).toBeHidden();
  expect(calls).toEqual(['GET', 'GET']);
  const targetCard = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Viaje', exact: true }) });
  await targetCard.getByText('Ver evolución mensual y supuestos', { exact: true }).press('Enter');
  await expect(scenarioHeading).toBeHidden();
});

test('allows retry and does not invent an estimate when no compatible goals exist', async ({ page }) => {
  let failing = true;
  await page.route('**/api/v1/planning?month=*', (route) => failing
    ? route.fulfill({ status: 503, json: {} })
    : route.fulfill({ json: { data: { goals: [] } } }));
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar un objetivo de ahorro' });
  await panel.getByRole('button', { name: 'Consultar objetivos' }).click();
  await expect(panel.getByRole('alert')).toContainText('No se pudieron consultar los objetivos');
  failing = false;
  await panel.getByRole('button', { name: 'Volver a consultar objetivos' }).click();
  await expect(panel.getByText('No hay objetivos activos comparables')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Revisar todos los objetivos' })).toBeVisible();
  await expect(panel.getByText('Ahorro estimado para la fecha objetivo')).toHaveCount(0);
});

for (const reason of ['missing', 'paused', 'scope', 'currency'] as const) {
  test('opens the read-only goals list when the linked scenario is ' + reason, async ({ page }) => {
    const linked = reason === 'missing' ? [] : [{
      ...goal,
      status: reason === 'paused' ? 'paused' : 'active',
      scopeMatches: reason !== 'scope',
      currencyMatches: reason !== 'currency',
    }];
    const calls: string[] = [];
    await page.route('**/api/v1/planning?month=*', (route) => {
      calls.push(route.request().method());
      return route.fulfill({ json: { data: planning([{ ...goal, id: otherId, name: 'Mudanza' }, ...linked]) } });
    });
    await page.route('**/api/v1/planning/goals/**', async (route) => {
      calls.push(route.request().method());
      await route.abort();
    });
    await page.goto(targetLink);
    await expect(page.getByText('Este escenario ya no está disponible.', { exact: false })).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Mudanza', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Comparar otro escenario de/ })).toHaveCount(0);
    expect(calls).toEqual(['GET']);
  });
}

test('shows only an estimated contribution limited by cash, not the final amount needed to reach the goal', async ({ page }) => {
  const plannedContributionMinor = 30000;
  const row = (month: string, actualContributionMinor: number, projectedBalanceMinor: number, availableCashMinor: number) =>
    ({ month, plannedContributionMinor, actualContributionMinor, projectedBalanceMinor, availableCashMinor });
  const constrained = row('2027-03', 12000, 22000, 12000);
  const terminal = row('2027-04', 28000, 50000, 49000);
  const later = row('2027-05', 0, 50000, 43000);
  const alreadyReached = { ...goal, id: 'reached', initialAmountMinor: 50000, name: 'Alcanzado' };
  const makeGoal = (id: string, name: string, entries: ReturnType<typeof row>[]) => ({
    ...goal, id, name, monthlyContributionMinor: plannedContributionMinor,
    projection: { ...goal.projection, monthlyProjection: entries, targetDate: goal.targetDate },
  });
  const calls: string[] = [];
  await page.route('**/api/v1/planning?month=*', (route) => {
    calls.push(route.request().method());
    return route.fulfill({ json: { data: planning([
      makeGoal(targetId, 'Viaje', [constrained, terminal, later]),
      { ...makeGoal(otherId, 'Mudanza', [terminal, later]), initialAmountMinor: 22000 },
      makeGoal('invalid', 'Fecha inválida', [row('2027-13', 12000, 22000, 12000)]),
      { ...alreadyReached, projection: { ...alreadyReached.projection, goalReachedInitially: true, monthlyProjection: [later] } },
    ]) } });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar un objetivo de ahorro' });
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
  await page.getByText('Planificar mi dinero', { exact: true }).press('Enter');
  await page.getByRole('link', { name: 'Revisar objetivo', exact: true }).press('Enter');
  await panel.getByRole('button', { name: 'Consultar objetivos' }).press('Enter');
  const select = panel.getByRole('combobox', { name: 'Objetivo a revisar' });
  await select.selectOption(targetId);
  const note = panel.locator('p').filter({ hasText: /^Primera aportación limitada en la simulación:/u });
  await expect(note).toContainText('marzo de 2027');
  await expect(note).toContainText(/120,00\s*€ estimados frente a 300,00\s*€ previstos/u);
  await expect(note).toContainText('No es una aportación registrada');
  for (const theme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await note.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(note).toBeInViewport({ ratio: 0.99 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  for (const id of [otherId, 'invalid', 'reached']) {
    await select.selectOption(id);
    await expect(note).toHaveCount(0);
  }
  expect(calls).toEqual(['GET']);
});

for (const activateSkip of [false, true]) {
  test('a delayed savings scenario respects ' + (activateSkip ? 'the activated skip link' : 'keyboard focus on the skip link'), async ({ page }) => {
    let release = () => {};
    const wait = new Promise<void>(resolve => { release = resolve; });
    const calls: string[] = [];
    await page.route('**/api/v1/planning?month=*', async route => {
      calls.push(route.request().method());
      await wait;
      await route.fulfill({ json: { data: planning([goal]) } });
    });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(targetLink);
    const skip = page.getByRole('link', { name: 'Saltar al contenido principal' });
    try {
      await expect(page.getByText('Cargando objetivos y compromisos locales…')).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(skip).toBeFocused();
      if (activateSkip) await page.keyboard.press('Enter');
    } finally { release(); }

    const scenario = page.getByRole('heading', { name: 'Comparar otro escenario de Viaje' });
    const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Viaje', exact: true }) });
    await expect(card).toBeVisible();
    if (activateSkip) {
      await expect(page).toHaveURL(/#main-content$/u);
      await expect(page.getByRole('main')).toBeFocused();
    } else {
      await expect(page).toHaveURL(new RegExp(targetLink + '$'));
      await expect(skip).toBeFocused();
    }
    await expect(scenario).toBeHidden();
    await card.getByText('Ver evolución mensual y supuestos', { exact: true }).press('Enter');
    await expect(scenario).toBeVisible();
    expect(calls).toEqual(['GET']);
  });
}
