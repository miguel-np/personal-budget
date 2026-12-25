import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const accountScope = {
  mode: 'all', accountIds: ['synthetic-account-1', 'synthetic-account-transfer-eur', 'synthetic-account-2'],
  label: 'Todas las cuentas abiertas (3)',
};
const dates = { asOfDate: '2027-01-01', startDate: '2027-01-01', endDate: '2027-01-30' };

for (const width of [320, 768, 1280]) for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${width}px ${colorScheme}`, () => {
    test.use({ viewport: { width, height: 900 }, colorScheme, reducedMotion: 'reduce' });
    test('loaded projection and scenario keep horizontal scrolling inside the named table', async ({ page, request }) => {
      const reset = await request.post(fixture + '/__test__/reset');
      expect(reset.ok()).toBe(true);
      await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
      const nonReads: string[] = [];
      page.on('request', entry => {
        if (entry.method() !== 'GET') nonReads.push(entry.method() + ' ' + new URL(entry.url()).pathname);
      });
      let calls = 0;
      await page.route('**/api/v1/cash-flow/project', route => {
        const body = route.request().postDataJSON() as { reserveMinor: number; scenario?: { date: string; label: string; amountMinor: number } };
        calls += 1;
        if (calls === 2) return route.fulfill({ status: 503, json: { error: { message: 'No se pudo recalcular el flujo de caja.' } } });
        const scenario = body.scenario;
        const scenarioMinor = scenario ? -scenario.amountMinor : 0;
        const balance = 13_000 + scenarioMinor;
        return route.fulfill({ json: { data: {
          ...dates, currency: 'EUR', accountScope, unknownOpeningAccounts: [], actualEvents: [], manualEvents: [],
          scenarioEvents: scenario ? [{ ...scenario, id: 'scenario', amountMinor: scenarioMinor, source: 'scenario' }] : [],
          duplicateCommitmentIds: [], possibleDuplicateCommitments: [], notes: [],
          projection: {
            ...dates, openingBalanceMinor: 13_000, endingBalanceMinor: balance, minimumProjectedBalanceMinor: balance,
            minimumBalanceDate: scenario ? scenario.date : dates.startDate, reserveMinor: body.reserveMinor,
            firstReserveBreachDate: scenario ? scenario.date : null,
            totalInflowMinor: 0, totalOutflowMinor: -scenarioMinor, netChangeMinor: scenarioMinor,
            warnings: [], assumptions: [], sourceTotals: {},
            timeline: [{ date: '2027-01-03', actualNetChangeMinor: 0, actualClearedCount: 0, actualPendingCount: 0,
              actualUnknownCount: 0, commitmentNetChangeMinor: 0, confirmedRecurringNetChangeMinor: 0,
              recurringCandidateNetChangeMinor: 0, scenarioNetChangeMinor: scenarioMinor, totalInflowMinor: 0,
              totalOutflowMinor: -scenarioMinor, netChangeMinor: scenarioMinor, projectedBalanceMinor: balance,
              belowReserve: balance < body.reserveMinor, eventIds: scenario ? ['scenario'] : [] }],
          },
        } } });
      });
      await page.goto('/planning');
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      const panel = page.locator('#planning-cash-flow');
      const reserve = panel.getByLabel('Reserva mínima opcional (EUR)');
      const calculate = panel.getByRole('button', { name: 'Calcular flujo de caja' });
      await reserve.fill('100');
      await calculate.press('Enter');
      await expect(panel.locator('.cash-flow-reserve')).toContainText(/Reserva aplicada a esta proyección: 100,00\s*€/u);
      await reserve.fill('270');
      await calculate.press('Enter');
      await expect(panel.getByRole('alert')).toContainText('No se pudo recalcular el flujo de caja.');
      await expect(panel.getByText('Último cálculo disponible.', { exact: true })).toBeVisible();
      await expect(panel.locator('.cash-flow-reserve')).toContainText(/100,00\s*€/u);
      await reserve.fill('100');
      await calculate.press('Enter');
      await expect(panel.getByText('Último cálculo disponible.', { exact: true })).toHaveCount(0);
      const scenario = panel.getByRole('region', { name: 'Simular un cobro o un pago' });
      await scenario.getByLabel('Fecha').fill('2027-01-03');
      await scenario.getByLabel('Importe (EUR)').fill('50');
      await scenario.getByRole('button', { name: 'Simular sin guardar' }).press('Enter');
      await expect(panel.getByText('Escenario de gasto o ingreso')).toBeVisible();
      await expect(panel.getByText('El saldo caería por debajo de la reserva el 2027-01-03.')).toBeVisible();
      const region = panel.getByRole('region', { name: /Proyección diaria de saldo;/u });
      await expect(region.getByRole('columnheader', { name: 'Saldo estimado' })).toBeVisible();
      await expect(region.getByRole('cell', { name: /^80,00\s*€$/u })).toBeVisible();
      await region.focus();
      await expect(region).toBeFocused();
      const sizes = await region.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
      expect(sizes.width).toBeLessThanOrEqual(width);
      if (width < 900) {
        expect(sizes.scroll).toBeGreaterThan(sizes.width);
        await region.evaluate(element => { element.scrollLeft = element.scrollWidth; });
        expect(await region.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(calls).toBe(4);
      expect(nonReads).toEqual(Array(4).fill('POST /api/v1/cash-flow/project'));
      const state = await (await request.get(fixture + '/__test__/state')).json();
      expect(state.transactionWrites).toBe(0);
      expect(state.commitCount).toBe(0);
    });
  });
}
