import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

for (const [width, theme] of [[320, 'light'], [320, 'dark'], [768, 'light'], [768, 'dark'], [1280, 'light'], [1280, 'dark']] as const) {
  test(`local diagnostics distinguish malformed replies and inactive budget (${width}, ${theme})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const writes: string[] = [];
    await page.route('**/*', route => {
      const target = new URL(route.request().url());
      if (target.hostname !== '127.0.0.1' || route.request().method() !== 'GET') {
        writes.push(target.pathname);
        return route.abort();
      }
      return route.fallback();
    });
    await page.goto('/settings');
    const diagnostics = page.getByRole('article', { name: 'Estado de los servicios' });
    const api = diagnostics.getByRole('listitem').filter({ hasText: 'API local' });
    const budget = diagnostics.getByRole('listitem').filter({ hasText: 'Presupuesto local' });
    const refresh = diagnostics.getByRole('button', { name: 'Actualizar diagnóstico' });
    await expect(api.locator('.settings-service-state')).toHaveText('Disponible');
    await expect(budget.locator('.settings-service-state')).toHaveText('Disponible');
    let mode: 'malformed' | 'selection' | 'healthy' = 'malformed';
    await page.route('**/health', route => mode === 'malformed'
      ? route.fulfill({ contentType: 'application/json', body: 'JSON inválido' })
      : route.fulfill({ json: { status: 'ok', service: 'synthetic-fixture-api' } }));
    await page.route('**/ready', route => route.fulfill({ json: mode === 'malformed'
      ? { status: 'unexpected' } : { status: mode === 'selection' ? 'budget_selection_required' : 'configured' } }));
    await refresh.press('Enter');
    await expect(refresh).toHaveAttribute('aria-disabled', 'false');
    await expect(api.locator('.settings-service-state')).toHaveText('Sin comprobar');
    await expect(budget.locator('.settings-service-state')).toHaveText('Sin comprobar');
    await expect(diagnostics.getByText(/No se pudo comprobar el estado de todos los servicios/u)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    mode = 'selection';
    await refresh.press('Enter');
    await expect(refresh).toHaveAttribute('aria-disabled', 'false');
    await expect(api.locator('.settings-service-state')).toHaveText('Disponible');
    await expect(budget.locator('.settings-service-state')).toHaveText('Seleccionar presupuesto');
    await expect(budget.getByText(/no hay un presupuesto activo/i)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    mode = 'healthy';
    await refresh.press('Enter');
    await expect(refresh).toHaveAttribute('aria-disabled', 'false');
    await expect(api.locator('.settings-service-state')).toHaveText('Disponible');
    await expect(budget.locator('.settings-service-state')).toHaveText('Disponible');
    await expect(refresh).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(writes).toEqual([]);
  });
}
