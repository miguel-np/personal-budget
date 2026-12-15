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
  await page.route(/\/api\/v1\/planning\?month=/, async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.goals = [sampleGoal];
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/goals');
  const goal = page.locator('.goal-card').filter({ hasText: 'Fondo de estudio' });
  await expect(goal.getByRole('progressbar', { name: 'Ahorro inicial registrado para Fondo de estudio' })).toHaveAttribute('value', '25');
  await expect(goal.getByText('75 %', { exact: false })).toBeVisible();
  await expect(goal.getByText('Objetivo alcanzado', { exact: true })).toHaveCount(0);
  await page.getByLabel('Estado del objetivo').selectOption('paused');
  await expect(page.getByText('No hay objetivos con ese estado.')).toBeVisible();
  await page.getByLabel('Estado del objetivo').selectOption('all');
  await goal.getByRole('button', { name: 'Editar' }).click();
  await expect(page.getByRole('textbox', { name: 'Nombre del objetivo' })).toBeFocused();
  await page.getByRole('button', { name: 'Cancelar edición' }).click();
  await expect(page.getByRole('heading', { name: 'Tus objetivos (1)' })).toBeFocused();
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
  await page.route(request, async (route) => {
    const month = new URL(route.request().url()).searchParams.get('month')!;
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
  await page.goto('/goals');
  const charge = page.locator('.agenda-item').filter({ hasText: 'Cargo del mes original' });
  await expect(charge).toContainText(/GBP|£/);
  const targetMonth = (previousMonth === '2030-10' ? '2030-11' : '2030-10');
  await page.locator('input[type="month"]').fill(targetMonth);
  await expect(page.getByRole('button', { name: 'Reintentar agenda' })).toBeVisible();
  await expect(charge).toHaveCount(0);
  fail = false;
  await page.getByRole('button', { name: 'Reintentar agenda' }).click();
  await expect(page.getByText('Cargo del mes elegido')).toBeVisible();
  await page.getByRole('button', { name: 'Calendario mensual' }).click();
  const calendar = page.getByRole('region', { name: /^Calendario de/ });
  await expect(calendar).toContainText('Cargo del mes elegido');
  await calendar.focus();
  await expect(calendar).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(await calendar.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
});
