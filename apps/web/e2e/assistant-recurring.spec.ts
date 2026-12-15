import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request, page }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.clock.setFixedTime(new Date('2027-03-12T12:00:00Z'));
});

test('finds local patterns, exposes observed evidence and preserves the period on the source link', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  let calls = 0;
  let external = 0;
  await page.route('**/api/v1/assistant/chat', async (route) => { external += 1; await route.abort(); });
  await page.route('**/api/v1/insights/recurring?*', async (route) => {
    calls += 1;
    const url = new URL(route.request().url());
    expect(route.request().method()).toBe('GET');
    expect(url.searchParams.get('startDate')).toBe('2026-10-01');
    expect(url.searchParams.get('endDate')).toBe('2027-03-12');
    await route.fulfill({ json: { data: [{
      payee: 'internet', payeeVariants: ['Internet sintético'], accountId: 'demo', categoryId: null,
      currencyCode: 'EUR', occurrenceCount: 3, firstDate: '2026-12-03', lastDate: '2027-02-03',
      dates: ['2026-12-03', '2027-01-03', '2027-02-03'], meanAbsoluteAmountMinor: 2300,
      estimatedIntervalDays: 31, refundsExcluded: 1,
    }], sourceRecords: 5, accountScope: { label: 'Cuentas sintéticas', accountIds: ['demo'], accountNames: ['Cuenta prueba'] } } });
  });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar cargos recurrentes' });
  await page.getByRole('link', { name: 'Revisar cargos', exact: true }).press('Enter');
  await expect(panel.getByRole('heading', { name: 'Revisar cargos recurrentes' })).toBeFocused();
  expect(calls).toBe(0);
  await panel.getByRole('button', { name: 'Buscar posibles recurrencias' }).press('Enter');
  await expect(panel).toContainText('1 posible patrón');
  await expect(panel).toContainText('Cuenta prueba');
  await expect(panel).toContainText('Intervalo estimado: 31 días');
  await panel.getByText('Ver fechas de Internet sintético').press('Enter');
  await expect(panel.getByText('Abonos no incluidos en la media: 1.')).toBeVisible();
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  expect(external).toBe(0);
  await expect(panel.getByRole('link', { name: 'Ver todos los movimientos del periodo' }))
    .toHaveAttribute('href', '/movements?startDate=2026-10-01&endDate=2027-03-12');
});

test('distinguishes a service error, no data and insufficient patterns', async ({ page }) => {
  let records = -1;
  await page.route('**/api/v1/insights/recurring?*', async (route) => {
    if (records === -1) return route.fulfill({ status: 503 });
    return route.fulfill({ json: { data: [], sourceRecords: records, accountScope: { label: 'Cuentas sintéticas', accountIds: [], accountNames: [] } } });
  });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar cargos recurrentes' });
  await panel.getByRole('button', { name: 'Buscar posibles recurrencias' }).click();
  await expect(panel.getByRole('alert')).toContainText('No se pudo consultar el historial');
  records = 0;
  await panel.getByRole('button', { name: 'Volver a buscar' }).click();
  await expect(panel).toContainText('No hay movimientos en el periodo');
  records = 2;
  await panel.getByRole('button', { name: 'Buscar posibles recurrencias' }).click();
  await expect(panel).toContainText('No se detectaron patrones suficientes');
});
