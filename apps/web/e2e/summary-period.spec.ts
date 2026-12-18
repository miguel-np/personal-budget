import { expect, test } from '@playwright/test';

test('changes the summary period with a keyboard on narrow screens', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/');
  const disclosure = page.locator('summary').filter({ hasText: 'Cambiar periodo' });
  const yearMode = page.getByRole('button', { name: 'Año', exact: true });
  await expect(yearMode).toBeHidden();
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await yearMode.focus();
  await page.keyboard.press('Enter');
  await expect(yearMode).toHaveAttribute('aria-pressed', 'true');
  const year = page.getByRole('spinbutton', { name: 'Selecciona un año' });
  await year.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await year.pressSequentially('2025');
  await expect(year).toHaveValue('2025');
  await expect(page.locator('.period-caption')).toContainText('2025');
  await expect(year).toBeFocused();
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(yearMode).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(yearMode).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Balance del periodo' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const menu = page.getByRole('button', { name: 'Todas las secciones' });
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(menu.or(page.getByRole('button', { name: 'Cerrar menú' }))).toHaveAttribute('aria-expanded', 'true');
  const settings = page.getByRole('link', { name: 'Configuración', exact: true });
  await settings.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Configuración', exact: true })).toBeVisible();
});


for (const { name, prior, warning } of [
  { name: 'different accounts', prior: { accountScope: { label: 'Una cuenta', accountIds: ['previous'] } },
    warning: 'Los periodos usan cuentas distintas.' },
  { name: 'different currency', prior: { currency: 'GBP' }, warning: 'Los periodos usan divisas distintas.' },
  { name: 'no activity', prior: { transactionCount: 0, incomeMinor: 0, expenseMinor: 0, savingsMinor: 0 },
    warning: 'Al menos un periodo no tiene ingresos ni gastos registrados.' },
  { name: 'incomplete conversions', prior: { unconvertedTransactionCount: 1 }, warning: 'Hay movimientos sin convertir.' },
  { name: 'compatible periods', prior: {}, warning: '' },
]) {
  test('summary checks comparable data for ' + name, async ({ page, request }) => {
    const fixture = 'http://127.0.0.1:3000';
    await request.post(fixture + '/__test__/reset');
    await page.setViewportSize({ width: 320, height: 800 });
    await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
    const response = await request.get(fixture + '/api/v1/reports/summary?startDate=2026-12-01&endDate=2026-12-31');
    const { data } = await response.json();
    await page.route('**/api/v1/reports/summary?*', route => {
      const url = new URL(route.request().url());
      const startDate = url.searchParams.get('startDate');
      const previous = startDate?.startsWith('2026-11');
      return route.fulfill({ json: { data: {
        ...data, startDate, endDate: url.searchParams.get('endDate'), currency: 'EUR',
        transactionCount: 3, unconvertedTransactionCount: 0, expenseMinor: previous ? 30000 : 10000,
        accountScope: { ...data.accountScope, label: 'Una cuenta', accountIds: ['actual'] },
        ...(previous ? prior : {}),
      } } });
    });
    await page.goto('/');
    const signals = page.getByRole('region', { name: 'Dónde se va el dinero y qué puedo mejorar' });
    if (warning) {
      await expect(signals.getByText('Comparación no disponible', { exact: true })).toBeVisible();
      await expect(signals).toContainText(warning);
      await expect(signals.getByText('Cambio absoluto:', { exact: false })).toHaveCount(0);
    } else {
      await expect(signals.getByRole('heading', { name: 'Cambio frente al periodo previo' })).toBeVisible();
      await expect(signals.getByText(/Cambio absoluto:.*200,00/u)).toBeVisible();
    }
    await expect(page.getByRole('heading', { name: 'Balance del periodo' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}
