import { expect, test } from '@playwright/test';

const sections = ['/', '/movements', '/reports', '/budgets', '/review', '/intelligence', '/assistant'];

test('the connection status meets text contrast in both themes at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const section of sections) {
      await page.goto(section);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const status = page.locator('.header-status');
      await expect(status).toBeVisible();
      const contrast = await status.evaluate(element => {
        function channels(value: string) {
          return value.match(/[\d.]+/gu)?.map(Number) ?? [];
        }
        function luminance(rgb: readonly number[]) {
          const coefficients = [0.2126, 0.7152, 0.0722];
          return coefficients.reduce((sum, weight, index) => {
            const value = (rgb[index] ?? 0) / 255;
            return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
          }, 0);
        }
        const layers: number[][] = [];
        for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
          layers.unshift(channels(getComputedStyle(ancestor).backgroundColor));
        }
        let background = [255, 255, 255];
        for (const layer of layers) {
          const alpha = layer[3] ?? 1;
          background = background.map((channel, index) => (layer[index] ?? 0) * alpha + channel * (1 - alpha));
        }
        const foreground = channels(getComputedStyle(element).color);
        const alpha = foreground[3] ?? 1;
        const light = luminance(background);
        const dark = luminance(background.map((channel, index) => (foreground[index] ?? 0) * alpha + channel * (1 - alpha)));
        return (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05);
      });
      expect(contrast, theme + ' · ' + section).toBeGreaterThanOrEqual(4.5);
    }
  }
});
