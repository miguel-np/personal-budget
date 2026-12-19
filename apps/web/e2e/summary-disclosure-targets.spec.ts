import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  const response = await request.post('http://127.0.0.1:3000/__test__/reset');
  expect(response.ok()).toBe(true);
});

const disclosures = ['Ver evidencia y criterio', 'Supuestos de la previsión', 'Ver datos en tabla'];

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1340]) {
    test(`Summary disclosures have touch targets and work by keyboard at ${width}px, ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      const controls = disclosures.map(name => page.locator('.summary-overview summary').getByText(name, { exact: true }).first());
      for (const control of controls) await expect(control).toBeVisible();

      // Measure disclosure interactions only, after the initial data and controls are visible.
      const apiCalls: string[] = [];
      page.on('request', request => {
        if (new URL(request.url()).pathname.startsWith('/api/')) apiCalls.push(request.url());
      });
      for (const control of controls) {
        const metrics = await control.evaluate(element => {
          const box = element.getBoundingClientRect();
          return { width: box.width, height: box.height, marker: getComputedStyle(element).display };
        });
        expect(metrics.width).toBeGreaterThanOrEqual(44);
        expect(metrics.height).toBeGreaterThanOrEqual(44);
        expect(metrics.marker).toBe('list-item');
        await control.press('Enter');
        await expect(control).toBeFocused();
        await expect(control.locator('..')).toHaveAttribute('open', '');
        const focus = await control.evaluate(element => {
          const style = getComputedStyle(element);
          return { shown: element.matches(':focus-visible') && style.outlineStyle !== 'none', width: parseFloat(style.outlineWidth) };
        });
        expect(focus).toEqual({ shown: true, width: 3 });
        await control.press('Space');
        await expect(control).toBeFocused();
        await expect(control.locator('..')).not.toHaveAttribute('open');
      }
      expect(apiCalls).toEqual([]);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
}
