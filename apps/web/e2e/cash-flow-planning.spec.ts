import { expect, test } from '@playwright/test';

test('distinguishes recorded inputs, projected reserve and a non-persisted scenario on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let calls = 0;
  await page.route('**/api/v1/cash-flow/project', async (route) => {
    const body = route.request().postDataJSON() as { reserveMinor: number; scenario?: { date: string; direction: string; amountMinor: number } };
    calls += 1;
    const simulated = Boolean(body.scenario);
    const minimum = calls === 1 ? null : 8_000;
    expect(body.reserveMinor).toBe(10_000);
    if (simulated) expect(body.scenario).toMatchObject({ date: '2027-01-03', direction: 'expense', amountMinor: 5_000 });
    const dates = { asOfDate: '2027-01-01', startDate: '2027-01-01', endDate: '2027-01-30' };
    await route.fulfill({ json: { data: {
      ...dates, currency: 'EUR', unknownOpeningAccounts: [], actualEvents: [], manualEvents: [],
      duplicateCommitmentIds: [], possibleDuplicateCommitments: [], notes: [],
      scenarioEvents: simulated ? [{ id: 'scenario', date: '2027-01-03', amountMinor: -5_000, source: 'scenario', label: 'Pago hipotético' }] : [],
      projection: { ...dates, openingBalanceMinor: minimum === null ? null : 13_000, endingBalanceMinor: minimum,
        minimumProjectedBalanceMinor: minimum, minimumBalanceDate: minimum === null ? null : '2027-01-03', reserveMinor: 10_000,
        firstReserveBreachDate: simulated ? '2027-01-03' : null,
        totalInflowMinor: 0, totalOutflowMinor: simulated ? 5_000 : 0, netChangeMinor: simulated ? -5_000 : 0,
        warnings: [], assumptions: [], timeline: [], sourceTotals: {} },
    } } });
  });
  await page.goto('/planning');
  await page.getByLabel('Reserva mínima opcional (EUR)').fill('100');
  await page.getByLabel('Reserva mínima opcional (EUR)').press('Enter');
  await expect(page.getByText('No puede evaluarse sin conocer el saldo inicial.', { exact: false })).toBeVisible();
  await expect(page.getByText('Proyección con datos registrados')).toBeVisible();
  const scenario = page.getByRole('region', { name: '¿Qué pasa si añado un gasto?' });
  await scenario.getByLabel('Fecha').fill('2027-01-03');
  await scenario.getByLabel('Importe (EUR)').fill('50');
  await scenario.getByRole('button', { name: 'Simular sin guardar' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Escenario de gasto o ingreso')).toBeVisible();
  await expect(page.getByText('El saldo caería por debajo de la reserva el 2027-01-03.')).toBeVisible();
  await expect(page.getByText('Pago hipotético', { exact: true })).toBeVisible();
  const jumps = page.getByRole('navigation', { name: 'En esta página' });
  await jumps.getByRole('link', { name: 'Deudas' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#planning-debts$/);
  await jumps.getByRole('link', { name: 'Flujo de caja' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#planning-cash-flow$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
