import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

for (const width of [320, 375, 390, 768, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`monthly trend keeps the month in view and explains its controls at ${width}px ${theme}`, async ({ page, request, baseURL }) => {
      const reset = await request.post(fixture + '/__test__/reset');
      expect(reset.ok()).toBe(true);
      await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      const origin = new URL(baseURL!).origin;
      const blocked: string[] = [];
      await page.route('**/*', route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== origin || req.method() !== 'GET') {
          blocked.push(req.method() + ' ' + url.pathname);
          return route.abort();
        }
        return route.fallback();
      });
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const panel = page.locator('.monthly-trend-panel');
      const region = panel.getByRole('region', { name: /Tabla de tendencia mensual/ });
      const table = region.getByRole('table');
      await expect(table).toBeVisible();
      await expect.soft(panel.getByText('Pulsa una gráfica o desliza la tabla para ver los importes.', { exact: true })).toBeVisible();
      const row = table.locator('tbody tr').first();
      const month = row.locator(':scope > :first-child');
      const target = row.getByRole('button', { name: /Ver importes de/ });
      await expect.soft(month).toHaveAttribute('scope', 'row');
      await expect.soft(row.getByRole('rowheader')).toHaveCount(1);
      const contrast = await month.evaluate(element => {
        const style = getComputedStyle(element);
        const luminance = (color: string) => {
          const channels = color.match(/\d+(?:\.\d+)?/gu)!.slice(0, 3).map(value => {
            const srgb = Number(value) / 255;
            return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
          });
          return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
        };
        const a = luminance(style.color);
        const b = luminance(style.backgroundColor);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      expect(contrast).toBeGreaterThanOrEqual(4.5);
      const values = await row.locator('.trend-number').allTextContents();
      expect(values).toHaveLength(3);
      await expect(target).toBeVisible();
      await target.press('Enter');
      const popup = row.locator('.trend-tooltip:popover-open');
      await expect(popup).toBeVisible();
      await expect(popup.locator('b')).toHaveText(values);
      await target.press('Escape');
      await expect(popup).toHaveCount(0);
      await expect(target).toBeFocused();
      const hasOverflow = await region.evaluate(element => element.scrollWidth > element.clientWidth + 2);
      if (width < 900) expect(hasOverflow).toBe(true);
      if (hasOverflow) {
        await region.evaluate(element => { element.scrollLeft = 0; });
        const before = await month.evaluate(element => element.getBoundingClientRect().left);
        await region.focus();
        await region.press('ArrowRight');
        await expect.poll(() => region.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
        await region.evaluate(element => { element.scrollLeft = element.scrollWidth; });
        const after = await month.evaluate(element => ({ left: element.getBoundingClientRect().left,
          background: getComputedStyle(element).backgroundColor, position: getComputedStyle(element).position }));
        expect.soft(Math.abs(after.left - before)).toBeLessThanOrEqual(1);
        expect.soft(after.position).toBe('sticky');
        expect.soft(after.background).not.toBe('rgba(0, 0, 0, 0)');
        await expect(region).toBeFocused();
        await expect(row.locator('.trend-number')).toHaveText(values);
        await region.press('Tab');
        await expect(target).toBeFocused();
        await expect.poll(() => target.evaluate(element => {
          const button = element.getBoundingClientRect();
          const month = element.closest('tr')!.firstElementChild!.getBoundingClientRect();
          const region = element.closest('.trend-table-wrap')!.getBoundingClientRect();
          return Math.max(month.right - button.left, button.right - region.right);
        })).toBeLessThanOrEqual(1);
        await target.press('Enter');
        await expect(popup.locator('b')).toHaveText(values);
        await target.press('Escape');
        await expect(popup).toHaveCount(0);
        await expect(target).toBeFocused();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(blocked).toEqual([]);
    });
  }
}
