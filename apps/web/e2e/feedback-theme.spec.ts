import { expect, test, type Locator, type Page } from '@playwright/test';

function channels(color: string): number[] {
  const hex = /^#([0-9a-f]{6})$/iu.exec(color.trim());
  if (hex) return hex[1]!.match(/../gu)!.map(value => Number.parseInt(value, 16));
  const values = color.match(/\d+(?:\.\d+)?/gu)?.slice(0, 3).map(Number);
  if (!values || values.length !== 3) throw new Error('Unsupported computed color: ' + color);
  return values;
}

function luminance(color: string): number {
  const normalized = channels(color).map(value => {
    const srgb = value / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return normalized[0]! * 0.2126 + normalized[1]! * 0.7152 + normalized[2]! * 0.0722;
}

function contrast(foreground: string, background: string): number {
  const left = luminance(foreground);
  const right = luminance(background);
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}

async function checkFeedback(container: Locator, text: Locator, theme: 'light' | 'dark', neutral = false) {
  await expect(container).toBeVisible();
  const background = await container.evaluate(element => getComputedStyle(element).backgroundColor);
  const style = await text.evaluate(element => {
    const CSS = getComputedStyle(element);
    return {
      color: CSS.color, size: Number.parseFloat(CSS.fontSize),
      neutral: getComputedStyle(document.documentElement).getPropertyValue('--text-secondary').trim(),
    };
  });
  expect.soft(contrast(style.color, background), 'Readable feedback text').toBeGreaterThanOrEqual(4.5);
  expect.soft(style.size, 'Feedback meets shared text size floor').toBeGreaterThanOrEqual(12);
  if (theme === 'light') expect.soft(luminance(background), 'Light feedback surface').toBeGreaterThan(0.65);
  else expect.soft(luminance(background), 'Dark feedback surface').toBeLessThan(0.15);
  if (neutral) expect.soft(channels(style.color), 'Informational feedback is not styled as success').toEqual(channels(style.neutral));
}

async function checkPageWidth(page: Page, width: number) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

test.beforeEach(async ({ request, page }) => {
  const reset = await request.post('http://127.0.0.1:3000/__test__/reset');
  expect(reset.ok()).toBe(true);
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
});

for (const [width, height] of [[320, 640], [768, 900], [1440, 900]] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(width + 'px ' + colorScheme, () => {
      test.use({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce' });

      test('shared feedback remains readable and coherent while real sections recover from failure', async ({ page, baseURL }, testInfo) => {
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

        let budgetUnavailable = true;
        await page.route(/\/api\/v1\/budgets\/\d{4}-\d{2}(?:\?|$)/u, route => budgetUnavailable
          ? route.fulfill({ status: 503, json: { error: { message: 'Presupuesto sintético no disponible.' } } })
          : route.fallback());

        await page.goto('/budgets');
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        const budgetError = page.getByRole('alert').filter({ hasText: 'No se ha podido consultar el presupuesto' });
        await expect(budgetError).toContainText('Presupuesto sintético no disponible.');
        await checkFeedback(budgetError, budgetError, colorScheme);
        const budgetRetry = budgetError.getByRole('button', { name: 'Reintentar', exact: true });
        await budgetRetry.focus();
        await expect(budgetRetry).toBeFocused();
        await checkPageWidth(page, width);
        if (width !== 768) await testInfo.attach('budget-error-' + width + '-' + colorScheme, {
          body: await page.screenshot(), contentType: 'image/png',
        });
        budgetUnavailable = false;
        await budgetRetry.press('Enter');
        await expect(budgetError).toHaveCount(0);
        await expect(page.getByText('Alimentación sintética', { exact: true })).toBeVisible();

        let planningUnavailable = true;
        await page.route(/\/api\/v1\/planning\?month=/u, route => planningUnavailable
          ? route.fulfill({ status: 503, json: { error: { message: 'Planificación sintética no disponible.' } } })
          : route.fallback());
        await page.goto('/goals#escenario-00000000-0000-0000-0000-000000000001');
        const planningError = page.getByRole('alert').filter({ hasText: 'No se ha podido actualizar la planificación' });
        await expect(planningError).toContainText('Planificación sintética no disponible.');
        await checkFeedback(planningError, planningError.locator('strong'), colorScheme);
        await checkFeedback(planningError, planningError.locator('p'), colorScheme);
        const planningRetry = planningError.getByRole('button', { name: 'Reintentar planificación' });
        await planningRetry.focus();
        await expect(planningRetry).toBeFocused();
        await checkPageWidth(page, width);
        if (width !== 768) await testInfo.attach('planning-error-' + width + '-' + colorScheme, {
          body: await page.screenshot(), contentType: 'image/png',
        });

        planningUnavailable = false;
        await planningRetry.press('Enter');
        await expect(planningError).toHaveCount(0);
        await expect(page.getByRole('heading', { name: 'Tus objetivos (0)' })).toBeVisible();
        const unavailable = page.getByText(/Este escenario ya no está disponible\./u);
        await checkFeedback(unavailable, unavailable, colorScheme, true);

        await page.route(/\/api\/v1\/intelligence\/findings\?/u, async route => {
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          const json = (await response.json()) as { data: Record<string, unknown> };
          await route.fulfill({ response, json: { ...json, data: { ...json.data, warnings: ['Cobertura sintética incompleta.'] } } });
        });
        await page.goto('/');
        const warning = page.getByRole('status').filter({ hasText: 'Cobertura parcial del análisis' });
        await expect(warning).toContainText('Cobertura sintética incompleta.');
        await checkFeedback(warning, warning, colorScheme);
        await checkPageWidth(page, width);
        expect(blocked).toEqual([]);
      });
    });
  }
}
