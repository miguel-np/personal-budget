import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
test.use({ timezoneId: 'UTC' });
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('context, evidence and decisions stay accessible on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/review');
  await page.getByRole('link', { name: 'Cambiar cuentas del análisis' }).click();
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeFocused();
  await page.getByRole('button', { name: 'Iniciar revisión' }).click();
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeFocused();
  await expect(page.locator('.periodic-review-overview')).toContainText('Cuentas de esta revisión');
  const finding = page.locator('.intelligence-card').first();
  const evidence = finding.getByText('Ver evidencia y criterio');
  await expect(evidence).toBeVisible();
  await expect(finding.locator('.intelligence-evidence')).not.toHaveAttribute('open', '');
  await evidence.focus();
  await evidence.press('Enter');
  await expect(finding.locator('.intelligence-evidence')).toHaveAttribute('open', '');
  const action = finding.getByRole('button', { name: 'Aplazar 7 días' });
  await action.focus();
  await action.press('Enter');
  await expect(finding.getByText(/Aplazado hasta/)).toBeVisible();
  await expect(finding.getByRole('heading')).toBeFocused();
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await page.getByRole('link', { name: 'Consultar historial' }).click();
  await expect(page.getByRole('heading', { name: 'Revisiones anteriores' })).toBeFocused();
});

test('failed regeneration keeps the previous result and its context', async ({ page }) => {
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).click();
  const overview = page.locator('.periodic-review-overview');
  await expect(overview).toBeVisible();
  const previous = await overview.locator('.review-range').innerText();
  await page.route('**/api/v1/reviews/periodic', (route) => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, json: { error: { message: 'No se pudo recalcular el periodo.' } } })
    : route.continue());
  await page.getByLabel('Fecha de referencia de la revisión').fill('2026-09-10');
  await page.getByRole('button', { name: 'Volver a generar' }).click();
  await expect(page.getByRole('alert')).toContainText('No se pudo recalcular el periodo.');
  await expect(overview.locator('.review-range')).toHaveText(previous);
  await expect(page.getByRole('heading', { name: 'Qué conviene revisar' })).toBeVisible();
});

test('a different currency prevents a misleading period variation', async ({ page }) => {
  await page.route('**/api/v1/reviews/periodic', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.comparison.summary.currency = 'USD';
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).click();
  const comparison = page.locator('.periodic-review-secondary article').filter({ hasText: 'Periodo anterior equivalente' });
  await expect(comparison).toContainText('No se muestra la variación: las divisas de los dos periodos son distintas.');
  await expect(comparison.getByText('Gastos', { exact: true })).toHaveCount(0);
});
