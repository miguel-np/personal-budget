import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' });

for (const colorScheme of ['light', 'dark'] as const) {
  test('review has one visible title and reaches the action at 320px with ' + colorScheme, async ({ page, request, baseURL }) => {
    await request.post('http://127.0.0.1:3000/__test__/reset');
    await page.emulateMedia({ colorScheme });
    const unexpected: string[] = [];
    let historyReads = 0;
    const origin = new URL(baseURL!).origin;
    await page.route('**/*', route => {
      const current = route.request();
      const url = new URL(current.url());
      if (url.origin !== origin || current.method() !== 'GET') {
        unexpected.push(current.method() + ' ' + url.pathname);
        return route.abort();
      }
      if (url.pathname === '/api/v1/reviews/periodic') historyReads++;
      return route.fallback();
    });

    await page.goto('/review');
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    const title = page.getByRole('heading', { level: 1, name: 'Revisión financiera', exact: true });
    const region = page.getByRole('region', { name: 'Preparación, resultados e historial' });
    const start = region.getByRole('button', { name: 'Iniciar revisión' });
    await expect(title).toBeVisible();
    await expect(page.locator('.page-subtitle').filter({ hasText: 'sin modificar tus movimientos ni presupuestos' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Revisión financiera periódica' })).toHaveCount(0);
    await expect(start).toBeEnabled();
    await expect(start).toBeInViewport({ ratio: 0.99 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect(await start.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.height >= 44 && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.bottom - 2));
    })).toBe(true);
    const controls = region.locator('.periodic-review-controls');
    await controls.locator('select').focus();
    await page.keyboard.press('Tab');
    const date = controls.getByLabel('Fecha de referencia de la revisión');
    await expect(date).toBeFocused();
    // Chromium can tab across the native date field's internal segments.
    for (let step = 0; step < 6 && await date.evaluate(el => el === document.activeElement); step++) {
      await page.keyboard.press('Tab');
    }
    await expect(start).toBeFocused();

    const jumps = region.getByRole('navigation', { name: 'En esta revisión' });
    await jumps.getByRole('link', { name: 'Cambiar cuentas del análisis' }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeFocused();
    await jumps.getByRole('link', { name: 'Consultar historial' }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Revisiones anteriores' })).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    expect(unexpected).toEqual([]);
    expect(historyReads).toBe(1);
  });
}
