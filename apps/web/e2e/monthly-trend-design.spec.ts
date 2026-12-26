import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const amounts = (month: string | null) => month === '2026-07'
  ? { incomeMinor: 0, expenseMinor: 0, savingsMinor: 0 }
  : month === '2026-08'
    ? { incomeMinor: 123_456, expenseMinor: 234_567, savingsMinor: -111_111 }
    : { incomeMinor: 123_456, expenseMinor: 23_456, savingsMinor: 100_000 };

for (const [width, height] of [[320, 640], [768, 900], [1440, 900]] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`monthly trend is readable, named and uses visible chart marks in ${theme} at ${width}px`, async ({ page, request, baseURL }) => {
      const reset = await request.post(fixture + '/__test__/reset');
      expect(reset.ok()).toBe(true);
      await page.clock.setFixedTime(new Date('2026-12-24T12:00:00Z'));
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });

      const origin = new URL(baseURL!).origin;
      const blocked: string[] = [];
      await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin || request.method() !== 'GET') {
          blocked.push(request.method() + ' ' + url.pathname);
          return route.abort();
        }
        return route.fallback();
      });
      // Replace only synthetic summary figures, never a saved movement or external request.
      await page.route(url => url.origin === origin && url.pathname === '/api/v1/reports/summary', async route => {
        const response = await route.fetch();
        const payload = await response.json() as { data?: Record<string, unknown> };
        const month = new URL(route.request().url()).searchParams.get('startDate')?.slice(0, 7) ?? null;
        if (response.ok() && payload.data) Object.assign(payload.data, amounts(month));
        await route.fulfill({ response, json: payload });
      });

      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const table = page.locator('.monthly-trend-panel .trend-table');
      await expect(table).toBeVisible();
      const row = (month: string) => table.locator('tbody tr').filter({
        has: page.locator('.trend-bars[aria-label^="' + month + ':"]'),
      });
      const zero = row('2026-07');
      const negative = row('2026-08');
      const positive = row('2026-09');
      await expect(zero).toHaveCount(1);
      await expect(negative).toHaveCount(1);
      await expect(positive).toHaveCount(1);
      const money = (minor: number) => new Intl.NumberFormat('es-ES', {
        style: 'currency', currency: 'EUR', maximumFractionDigits: 2,
      }).format(minor / 100);
      for (const [sample, month] of [[zero, '2026-07'], [negative, '2026-08'], [positive, '2026-09']] as const) {
        const expected = amounts(month);
        await expect(sample.locator('td.trend-number')).toHaveText([
          money(expected.incomeMinor), money(expected.expenseMinor), money(expected.savingsMinor),
        ]);
      }
      await expect(negative.locator('.trend-track').last().locator('span')).toHaveClass('expense');
      await expect(positive.locator('.trend-track').last().locator('span')).toHaveClass('income');
      const zeroWidths = await zero.locator('.trend-track > span').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width));
      expect(zeroWidths).toEqual([0, 0, 0]);

      await expect.soft(table.locator('caption')).toHaveCount(1);
      await expect.soft(table).toHaveAccessibleName('Tendencia mensual de ingresos, gastos y ahorro');
      const cellSizes = await table.locator('tbody td').evaluateAll(elements => elements.map(element => Number.parseFloat(getComputedStyle(element).fontSize)));
      expect(cellSizes.length).toBeGreaterThan(0);
      expect.soft(Math.min(...cellSizes), 'numeric and row-label typography floor').toBeGreaterThanOrEqual(12);

      const marks = await table.locator('.trend-track > span').evaluateAll(elements => {
        const luminance = (color: string) => {
          const values = color.match(/\d+(?:\.\d+)?/gu)?.slice(0, 3).map(Number);
          if (!values || values.length !== 3) throw new Error('Unsupported computed chart color: ' + color);
          const channels = values.map(value => {
            const srgb = value / 255;
            return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
          });
          return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
        };
        return elements.map(element => {
          const style = getComputedStyle(element);
          const track = getComputedStyle(element.parentElement!);
          const a = luminance(style.backgroundColor);
          const b = luminance(track.backgroundColor);
          return {
            kind: element.className, width: element.getBoundingClientRect().width,
            ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), animationName: style.animationName,
          };
        });
      });
      const visibleMarks = marks.filter(mark => mark.width > 0);
      expect(visibleMarks.some(mark => mark.kind === 'income')).toBe(true);
      expect(visibleMarks.some(mark => mark.kind === 'expense')).toBe(true);
      for (const mark of visibleMarks) {
        expect.soft(mark.ratio, mark.kind + ' against its own computed track').toBeGreaterThanOrEqual(3);
        expect.soft(mark.animationName, 'reduced-motion chart').toBe('none');
      }
      // Motion can be changed while reading a chart; the exact text stays available.
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'no-preference' });
      await expect(positive.locator('.trend-track > span').first()).toHaveCSS('animation-name', 'draw-value');
      for (const [sample, month] of [[zero, '2026-07'], [negative, '2026-08'], [positive, '2026-09']] as const) {
        const expected = amounts(month);
        await expect(sample.locator('td.trend-number')).toHaveText([
          money(expected.incomeMinor), money(expected.expenseMinor), money(expected.savingsMinor),
        ]);
      }
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await expect(positive.locator('.trend-track > span').first()).toHaveCSS('animation-name', 'none');
      expect(await zero.locator('.trend-track > span').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width))).toEqual([0, 0, 0]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(blocked).toEqual([]);
    });
  }
}
