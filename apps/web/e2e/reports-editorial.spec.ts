import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('report export puts scope first and clears the optional annex on cancel', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/reports');
  await page.getByRole('link', { name: 'Ir a exportar' }).press('Enter');
  const panel = page.getByRole('region', { name: 'Exportación de informes' });
  const prepare = panel.getByRole('button', { name: 'Preparar exportación del informe' });
  await prepare.press('Enter');
  const preview = panel.getByRole('region', { name: 'Previsualización de exportación del informe' });
  await expect(preview.getByRole('heading', { name: /aún no se ha creado ningún archivo/ })).toBeFocused();
  await expect(preview.getByText('Ámbito de cuentas', { exact: true })).toBeVisible();
  const annex = preview.getByRole('checkbox', { name: /Incluir anexo/ });
  await expect(annex).not.toBeChecked();
  await annex.check();
  await preview.getByRole('button', { name: 'Cancelar' }).press('Enter');
  await expect(prepare).toBeFocused();
  await expect(prepare).toHaveAttribute('aria-expanded', 'false');
  await prepare.press('Enter');
  await expect(annex).not.toBeChecked();
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

test('different analysis currencies are shown separately without a misleading difference', async ({ page, request }) => {
  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  const response = await request.get(fixture + '/api/v1/reports/summary?startDate=2026-12-01&endDate=2026-12-31');
  const payload = await response.json();
  await page.route('**/api/v1/reports/summary?*', (route) => {
    const url = new URL(route.request().url());
    const date = url.searchParams.get('startDate');
    return route.fulfill({ json: { data: { ...payload.data, startDate: date, endDate: url.searchParams.get('endDate'), currency: date?.startsWith('2026-11') ? 'GBP' : 'EUR' } } });
  });
  await page.goto('/reports');
  await expect(page.getByText('Los periodos usan divisas distintas. No se calcula la variación.', { exact: true })).toBeVisible();
  const comparison = page.locator('.report-comparison-rows');
  await expect(comparison).toContainText('GBP');
  await expect(comparison.getByText('Diferencia:', { exact: true })).toHaveCount(0);
});
