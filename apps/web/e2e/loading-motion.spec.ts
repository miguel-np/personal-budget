import { expect, test } from '@playwright/test';

function luminance(color: string): number {
  const values = color.match(/\d+(?:\.\d+)?/gu)?.slice(0, 3).map(Number);
  if (!values || values.length !== 3) throw new Error('Unsupported computed color: ' + color);
  const channels = values.map(value => {
    const srgb = value / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrast(foreground: string, background: string): number {
  const left = luminance(foreground);
  const right = luminance(background);
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}

test.beforeEach(async ({ request, page }) => {
  const reset = await request.post('http://127.0.0.1:3000/__test__/reset');
  expect(reset.ok()).toBe(true);
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
});

for (const [width, height] of [[320, 640], [768, 900], [1440, 900]] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    for (const reducedMotion of ['reduce', 'no-preference'] as const) {
      test.describe(width + 'px ' + colorScheme + ' ' + reducedMotion, () => {
        test.use({ viewport: { width, height }, colorScheme, reducedMotion });

        test('loading remains readable, uses the selected theme, honors motion preference and preserves focus', async ({ page, baseURL }, testInfo) => {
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

          let signalRequest!: () => void;
          let releaseRequest!: () => void;
          const started = new Promise<void>(resolve => { signalRequest = resolve; });
          const waiting = new Promise<void>(resolve => { releaseRequest = resolve; });
          await page.route(/\/api\/v1\/budgets\/\d{4}-\d{2}(?:\?|$)/u, async route => {
            signalRequest();
            await waiting;
            await route.fallback();
          });

          try {
            await page.goto('/budgets');
            await started;
            await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
            const pending = page.getByRole('status').filter({ hasText: 'Cargando el presupuesto…' });
            await expect(pending).toBeVisible();
            await expect(pending).toHaveCount(1);
            const month = page.getByLabel('Mes del presupuesto', { exact: true });
            await month.focus();
            await expect(month).toBeFocused();
            await expect(page.getByRole('heading', { name: 'Categorías de gasto', exact: true })).toHaveCount(0);

            const style = await pending.evaluate(element => {
              const spinner = element.querySelector<HTMLElement>('.spinner');
              if (!spinner) throw new Error('Loading indicator is missing');
              const loadingStyle = getComputedStyle(element);
              const spinnerStyle = getComputedStyle(spinner);
              return {
                background: loadingStyle.backgroundColor, text: loadingStyle.color,
                indicator: spinnerStyle.borderTopColor, animation: spinnerStyle.animationName,
                iterations: spinnerStyle.animationIterationCount,
                spinnerWidth: spinner.getBoundingClientRect().width,
                spinnerHeight: spinner.getBoundingClientRect().height,
                hiddenFromAccessibility: spinner.getAttribute('aria-hidden'),
                reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
              };
            });
            expect.soft(contrast(style.text, style.background), 'Readable loading text').toBeGreaterThanOrEqual(4.5);
            expect.soft(contrast(style.indicator, style.background), 'Visible loading indicator').toBeGreaterThanOrEqual(3);
            if (colorScheme === 'light') expect.soft(luminance(style.background), 'Light loading surface').toBeGreaterThan(0.65);
            else expect.soft(luminance(style.background), 'Dark loading surface').toBeLessThan(0.15);
            expect(style.reduced).toBe(reducedMotion === 'reduce');
            if (reducedMotion === 'reduce') {
              expect.soft(style.animation, 'No animation when reduced motion is requested').toBe('none');
            } else {
              expect(style.animation).toBe('spin');
              expect(style.iterations).toBe('infinite');
            }
            expect(style.spinnerWidth).toBeGreaterThanOrEqual(16);
            expect(style.spinnerHeight).toBeGreaterThanOrEqual(16);
            expect(style.hiddenFromAccessibility).toBe('true');
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

            if ((width === 320 || width === 1440) && reducedMotion === 'reduce') {
              await testInfo.attach('loading-' + width + '-' + colorScheme, { body: await page.screenshot(), contentType: 'image/png' });
            }

            releaseRequest();
            await expect(pending).toHaveCount(0);
            await expect(page.getByRole('heading', { name: 'Categorías de gasto', exact: true })).toBeVisible();
            await expect(page.getByText('Alimentación sintética', { exact: true })).toBeVisible();
            await expect(month).toBeFocused();
            expect(blocked).toEqual([]);
          } finally {
            releaseRequest();
          }
        });
      });
    }
  }
}
