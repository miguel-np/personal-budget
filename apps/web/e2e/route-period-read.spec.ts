import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

for (const [route, destination, readyEndpoint] of [
  ['/planning', 'Planificación', '/api/v1/insights/category-suggestions'],
  ['/assistant', 'Asistente', '/api/v1/assistant/status'],
] as const) {
  test('does not request the unused period summary on ' + route, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const summaries: string[] = [];
    let reportsOpen = false;
    await page.route('**/api/v1/preferences/currency', async route => {
      const response = await route.fetch();
      const payload = await response.json();
      if (route.request().method() === 'GET') await route.fulfill({ response, json: { ...payload, data: { ...payload.data, displayCurrency: 'GBP' } } });
      else await route.fulfill({ response, json: payload });
    });
    await page.route('**/api/v1/reports/summary?*', async route => {
      summaries.push(route.request().url());
      if (!reportsOpen) return route.fulfill({ status: 503, json: { error: { message: 'Informe sintético no disponible' } } });
      await route.continue();
    });

    const ready = page.waitForResponse(response => new URL(response.url()).pathname === readyEndpoint);
    await page.goto(route);
    await ready;
    const title = route === '/assistant' ? 'Asistente financiero' : destination;
    await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
    if (route === '/planning') await expect(page.getByLabel('Reserva mínima opcional (GBP)')).toBeVisible();
    expect(summaries).toEqual([]);
    await expect(page.getByText('Informe sintético no disponible')).toHaveCount(0);

    reportsOpen = true;
    const nav = page.getByRole('navigation', { name: 'Secciones de la aplicación' });
    await nav.getByRole('link', { name: 'Informes', exact: true }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Periodo actual y anterior', exact: true })).toBeVisible();
    expect(summaries).toHaveLength(2);
    // The returned synthetic report uses EUR; it must not override the confirmed GBP preference on return.
    const reopened = page.waitForResponse(response => new URL(response.url()).pathname === readyEndpoint);
    await nav.getByRole('link', { name: destination, exact: true }).press('Enter');
    await reopened;
    await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
    if (route === '/planning') await expect(page.getByLabel('Reserva mínima opcional (GBP)')).toBeVisible();
    expect(summaries).toHaveLength(2);

    await page.getByRole('link', { name: 'Personal Budget, ir al resumen' }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Resumen financiero', level: 1 })).toBeVisible();
    await expect(page.locator('#overview-heading')).toBeVisible();
    // Resumen also requests the six monthly trend windows, which remain unchanged.
    await expect.poll(() => summaries.length).toBe(10);

    if (route === '/planning') {
      await nav.getByRole('link', { name: 'Configuración', exact: true }).press('Enter');
      const settings = page.locator('.currency-settings');
      await settings.getByLabel('Divisa de análisis (código ISO de 3 letras)').fill('KWD');
      const saved = page.waitForResponse(response => response.url().endsWith('/api/v1/preferences/currency') && response.request().method() === 'PUT');
      await settings.getByRole('button', { name: 'Guardar preferencias' }).press('Enter');
      expect((await saved).ok()).toBe(true);
      await expect(settings.getByRole('button', { name: 'Guardar preferencias' })).toBeDisabled();
      const before = summaries.length;
      await nav.getByRole('link', { name: 'Planificación', exact: true }).press('Enter');
      await expect(page.getByLabel('Reserva mínima opcional (KWD)')).toBeVisible();
      expect(summaries).toHaveLength(before);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}
