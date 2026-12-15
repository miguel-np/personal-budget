import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('reviews a compatible goal without changing it and separates registered from estimated savings', async ({ page }) => {
  const calls: string[] = [];
  const goal = {
    id: 'travel', name: 'Viaje', status: 'active', scopeMatches: true, currencyMatches: true,
    currency: 'EUR', targetAmountMinor: 50000, initialAmountMinor: 10000, monthlyContributionMinor: 5000,
    targetDate: '2027-10-15', planningWarnings: [],
    projection: { isEstimate: true, currency: 'EUR', asOfDate: '2027-01-15', projectedBalanceMinor: 42500,
      requiredMonthlyContributionMinor: 6500, goalReachedInitially: false, assumptions: ['Historial local'], warnings: [] },
  };
  await page.route('**/api/v1/planning?month=*', async (route) => {
    calls.push(route.request().method());
    await route.fulfill({ json: { data: { currency: 'EUR', accountScope: { label: 'Cuenta corriente' },
      goals: [goal, { ...goal, id: 'paused', name: 'Pausado', status: 'paused' },
        { ...goal, id: 'outside', name: 'Fuera del ámbito', scopeMatches: false }] } } });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar un objetivo de ahorro' });
  await page.getByRole('link', { name: 'Revisar objetivo', exact: true }).press('Enter');
  await expect(panel.getByRole('heading', { name: 'Revisar un objetivo de ahorro' })).toBeFocused();
  expect(calls).toEqual([]);
  await panel.getByRole('button', { name: 'Consultar objetivos' }).press('Enter');
  const select = panel.getByRole('combobox', { name: 'Objetivo a revisar' });
  await expect(select.getByRole('option')).toHaveCount(2);
  await select.selectOption('travel');
  await expect(panel.getByText('Ahorro inicial registrado')).toBeVisible();
  await expect(panel.getByText('Ahorro estimado para la fecha objetivo')).toBeVisible();
  await expect(panel).toContainText('Cuenta corriente');
  await expect(panel.getByRole('link', { name: 'Objetivos', exact: true })).toHaveAttribute('href', '/goals');
  expect(calls).toEqual(['GET']);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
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
  await expect(panel.getByText('Ahorro estimado para la fecha objetivo')).toHaveCount(0);
});
