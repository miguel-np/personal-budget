import { expect, test, type Page } from '@playwright/test';

const navigation = { name: 'Secciones de la aplicación' };

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

async function allowOnlyLocalReads(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  const blocked: string[] = [];
  await page.route('**/*', route => {
    const current = route.request();
    const url = new URL(current.url());
    if (url.origin !== origin || current.method() !== 'GET') {
      blocked.push(current.method() + ' ' + url.pathname);
      return route.abort();
    }
    return route.fallback();
  });
  return blocked;
}

for (const [width, colorScheme] of [[320, 'dark'], [390, 'light']] as const) {
  test.describe('mobile navigation at ' + width + 'px', () => {
    test.use({ viewport: { width, height: 640 }, colorScheme, reducedMotion: 'reduce', isMobile: true, hasTouch: true });

    test('keyboard reveals each link and keeps the focus indicator inside the existing strip', async ({ page, baseURL }) => {
      const blocked = await allowOnlyLocalReads(page, baseURL);
      await page.goto('/review');
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      const nav = page.getByRole('navigation', navigation);
      const links = nav.getByRole('link');
      await expect(links).toHaveCount(12);
      await expect(page.getByRole('button', { name: 'Todas las secciones' })).toHaveCount(0);
      await expect(nav.getByRole('link', { name: 'Revisión financiera' })).toHaveAttribute('aria-current', 'page');
      const originalHeight = (await nav.boundingBox())!.height;
      await page.keyboard.press('Tab'); // Skip link
      await page.keyboard.press('Tab'); // Brand
      for (let index = 0; index < 12; index++) {
        await page.keyboard.press('Tab');
        const link = links.nth(index);
        await expect(link).toBeFocused();
        await expect.poll(() => link.evaluate(element => {
          const strip = element.closest('nav')!.getBoundingClientRect();
          const item = element.getBoundingClientRect();
          return item.left >= strip.left - 0.5 && item.right <= strip.right + 0.5 &&
            item.top >= strip.top && item.bottom <= strip.bottom;
        })).toBe(true);
        await expect(link).toHaveCSS('outline-style', 'solid');
        await expect(link).toHaveCSS('outline-width', '3px');
        await expect(link).toHaveCSS('outline-offset', '-4px');
      }
      expect((await nav.boundingBox())!.height).toBe(originalHeight);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/settings$/u);
      await expect(page.getByRole('heading', { level: 1, name: 'Configuración' })).toBeFocused();
      expect(blocked).toEqual([]);
    });

    test('a touch gesture still scrolls the strip and a tap follows the link', async ({ page, baseURL }) => {
      const blocked = await allowOnlyLocalReads(page, baseURL);
      await page.goto('/review');
      const nav = page.getByRole('navigation', navigation);
      const config = nav.getByRole('link', { name: 'Configuración' });
      await expect(nav.getByRole('link', { name: 'Revisión financiera' })).toHaveAttribute('aria-current', 'page');
      const before = await nav.evaluate(element => element.scrollLeft);
      const area = (await nav.boundingBox())!;
      const client = await page.context().newCDPSession(page);
      const y = area.y + area.height / 2;
      for (let swipe = 0; swipe < 5; swipe++) {
        const fullyVisible = await config.evaluate(element => {
          const box = element.getBoundingClientRect();
          const strip = element.closest('nav')!.getBoundingClientRect();
          return box.left >= strip.left - 0.5 && box.right <= strip.right + 0.5;
        });
        if (fullyVisible) break;
        const start = area.x + area.width - 18;
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start, y }] });
        for (let n = 1; n <= 10; n++) {
          await client.send('Input.dispatchTouchEvent', {
            type: 'touchMove', touchPoints: [{ x: start - n * (area.width - 40) / 10, y }],
          });
        }
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
      expect(await nav.evaluate(element => element.scrollLeft)).toBeGreaterThan(before);
      const box = (await config.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(area.x - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width + 0.5);
      await config.tap();
      await expect(page).toHaveURL(/\/settings$/u);
      await expect(page.getByRole('heading', { level: 1, name: 'Configuración' })).toBeFocused();
      expect(blocked).toEqual([]);
    });
  });
}

test('desktop keeps its external focus ring and all twelve links', async ({ page }) => {
  await page.setViewportSize({ width: 1340, height: 900 });
  await page.goto('/review');
  const nav = page.getByRole('navigation', navigation);
  await expect(nav.getByRole('link')).toHaveCount(12);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const first = nav.getByRole('link', { name: 'Resumen' });
  await expect(first).toBeFocused();
  await expect(first).toHaveCSS('outline-offset', '3px');
  expect(await nav.evaluate(element => element.scrollWidth)).toBe(await nav.evaluate(element => element.clientWidth));
});
