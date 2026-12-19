import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  const response = await request.post('http://127.0.0.1:3000/__test__/reset');
  expect(response.ok()).toBe(true);
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1340]) {
    test(`Intelligence shows one title and keyboard-ready filters at ${width}px, ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 600 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.route('**/api/v1/intelligence/findings?*', async route => {
        const response = await route.fetch();
        const json = await response.json();
        await route.fulfill({ response, json: { ...json, data: { ...json.data, aiEnabled: true } } });
      });
      const requests: string[] = [];
      page.on('request', request => {
        const { pathname } = new URL(request.url());
        if (pathname.startsWith('/api/')) requests.push(request.method() + ' ' + pathname);
      });
      await page.goto('/intelligence');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Inteligencia financiera');
      await expect(page.getByText('Filtra y revisa hallazgos de tus cuentas sin cambiar movimientos ni presupuestos en Actual.')).toBeVisible();
      const region = page.getByRole('region', { name: 'Hallazgos', exact: true });
      await expect(region.getByRole('heading', { name: 'Hallazgos', level: 2 })).toBeVisible();
      await expect(page.getByText('Centro de inteligencia financiera', { exact: true })).toHaveCount(0);
      const filters = region.getByRole('group', { name: 'Filtrar hallazgos' });
      const start = filters.getByLabel('Desde');
      const end = filters.getByLabel('Hasta');
      await expect(start).toBeInViewport({ ratio: 1 });
      await expect(end).toBeInViewport({ ratio: 1 });
      const kind = filters.getByLabel('Tipo de hallazgo');
      await expect(kind).toBeInViewport({ ratio: 1 });
      await start.focus();
      // Native date inputs may tab between date segments before leaving the control.
      for (const target of [end, kind]) {
        for (let move = 0; move < 6 && !await target.evaluate(element => element === document.activeElement); move++) {
          await page.keyboard.press('Tab');
        }
        await expect(target).toBeFocused();
      }
      await expect(region.getByRole('link', { name: 'Cambiar cuentas del análisis' })).toBeVisible();
      await expect(region.getByText('Divisa del análisis', { exact: true })).toBeVisible();
      await expect(region.getByRole('button', { name: 'Explicar con IA local' }).first()).toBeVisible();
      expect(requests.filter(request => request.includes('/intelligence/'))).toEqual(['GET /api/v1/intelligence/findings']);
      expect(requests.every(request => request.startsWith('GET '))).toBe(true);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
}

test('Periodic Review keeps its shared finding heading style and keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await page.goto('/review');
  await page.getByLabel('Fecha de referencia de la revisión').fill('2026-01-30');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  const card = page.locator('[data-review-finding]').filter({ hasText: 'Hay movimientos pendientes de clasificar' });
  const heading = card.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar', level: 4 });
  await expect(heading).toBeVisible();
  expect(await heading.evaluate(element => {
    const { fontSize, marginBottom } = getComputedStyle(element);
    const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return [parseFloat(fontSize) / rootSize, parseFloat(marginBottom) / rootSize];
  })).toEqual([1.12, 0.55]);
  await card.getByRole('button', { name: 'Marcar revisado' }).press('Enter');
  await expect(heading).toBeFocused();
});
