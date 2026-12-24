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
      await expect(page.getByRole('button', { name: 'Todas las secciones' })).toHaveAttribute('aria-expanded', 'false');
      await expect(nav.getByRole('link', { name: 'Revisión financiera' })).toHaveAttribute('aria-current', 'page');
      const originalHeight = (await nav.boundingBox())!.height;
      await page.keyboard.press('Tab'); // Skip link
      await page.keyboard.press('Tab'); // Brand
      await page.keyboard.press('Tab'); // All sections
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
      await page.keyboard.press('Home');
      await expect(links.first()).toBeFocused();
      await page.keyboard.press('End');
      await expect(links.last()).toBeFocused();
      await expect(links.last()).toBeInViewport({ ratio: .99 });
      expect((await nav.boundingBox())!.height).toBe(originalHeight);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/settings$/u);
      await expect(page.getByRole('heading', { level: 1, name: 'Configuración' })).toBeFocused();
      expect(blocked).toEqual([]);
    });

    test('one disclosure reveals all links, honors modified clicks and closes without losing focus', async ({ page, baseURL }) => {
      const blocked = await allowOnlyLocalReads(page, baseURL);
      await page.goto('/review');
      const nav = page.getByRole('navigation', navigation);
      const toggle = page.getByRole('button', { name: 'Todas las secciones' });
      const open = page.getByRole('button', { name: 'Cerrar menú' });
      const links = nav.getByRole('link');
      const brand = page.getByRole('link', { name: 'Personal Budget, ir al resumen' });
      const selected = nav.getByRole('link', { name: 'Revisión financiera' });
      const before = await nav.evaluate(element => element.scrollLeft);
      const [brandArea, toggleArea] = await Promise.all([brand.boundingBox(), toggle.boundingBox()]);
      expect(toggleArea!.width).toBeGreaterThanOrEqual(44);
      expect(toggleArea!.height).toBeGreaterThanOrEqual(44);
      expect(toggleArea!.x).toBeGreaterThanOrEqual(brandArea!.x + brandArea!.width);
      expect(toggleArea!.y).toBeLessThan(brandArea!.y + brandArea!.height);
      await toggle.press('Enter');
      await expect(open).toBeFocused();
      await expect(open).toHaveAttribute('aria-controls', 'app-navigation');
      await expect(open).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('navigation', navigation)).toHaveCount(1);
      expect(await nav.evaluate(element => element.scrollWidth)).toBe(await nav.evaluate(element => element.clientWidth));
      await expect(links).toHaveCount(12);
      await expect(selected).toHaveAttribute('aria-current', 'page');
      await page.keyboard.press('Tab');
      await expect(links.first()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(toggle).toBeFocused();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(await nav.evaluate(element => element.scrollLeft)).toBe(before);

      await toggle.tap();
      const config = nav.getByRole('link', { name: 'Configuración' });
      const opened = page.context().waitForEvent('page');
      await config.click({ modifiers: ['Control'] });
      const newTab = await opened;
      await newTab.waitForURL(/\/settings$/u);
      await newTab.close();
      await expect(page).toHaveURL(/\/review$/u);
      await expect(open).toHaveAttribute('aria-expanded', 'true');
      await config.tap();
      await expect(page).toHaveURL(/\/settings$/u);
      await expect(page.getByRole('heading', { level: 1, name: 'Configuración' })).toBeFocused();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await page.goBack();
      await expect(page).toHaveURL(/\/review$/u);
      await expect(selected).toHaveAttribute('aria-current', 'page');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(blocked).toEqual([]);
    });

    test('the open menu groups each link by task in reading and keyboard order', async ({ page, baseURL }) => {
      const blocked = await allowOnlyLocalReads(page, baseURL);
      await page.goto('/review');
      const nav = page.getByRole('navigation', navigation);
      const toggle = page.getByRole('button', { name: 'Todas las secciones' });
      await toggle.press('Enter');
      const groups = [
        ['Mi dinero', ['/', '/movements', '/accounts', '/patrimony']],
        ['Planificar', ['/budgets', '/planning', '/goals']],
        ['Analizar', ['/reports', '/intelligence', '/review']],
        ['Herramientas', ['/assistant', '/settings']],
      ] as const;
      await expect(nav.getByRole('group')).toHaveCount(groups.length);
      expect(await nav.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href'))))
        .toEqual(groups.flatMap(([, paths]) => [...paths]));
      for (const [label, paths] of groups) {
        const group = nav.getByRole('group', { name: label });
        await expect(group.getByRole('heading', { name: label })).toBeVisible();
        const links = group.getByRole('link');
        await expect(links).toHaveCount(paths.length);
        for (const [index, path] of paths.entries()) {
          await page.keyboard.press('Tab');
          const link = links.nth(index);
          await expect(link).toHaveAttribute('href', path);
          await expect(link).toBeFocused();
          const box = (await link.boundingBox())!;
          expect(box.width).toBeGreaterThanOrEqual(44);
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          await expect(link).toHaveCSS('outline-width', '3px');
        }
      }
      await nav.evaluate(element => {
        for (const text of element.querySelectorAll<HTMLElement>('.nav-group-label, .nav-item > span:last-child')) {
          text.style.fontSize = parseFloat(getComputedStyle(text).fontSize) * 2 + 'px';
        }
      });
      expect(await nav.evaluate(element => element.scrollWidth)).toBe(await nav.evaluate(element => element.clientWidth));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await nav.locator('a[aria-current="page"]').press('Enter');
      await expect(toggle).toBeFocused();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(nav.getByRole('group')).toHaveCount(0);
      await expect(page).toHaveURL(/\/review$/u);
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
  await expect(nav.locator('a svg[aria-hidden="true"]')).toHaveCount(12);
  await expect(nav.locator('a svg:not([aria-hidden="true"])')).toHaveCount(0);
  await expect(page.locator('.sidebar-footer')).toHaveCount(0);
  await expect(nav.getByRole('group')).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Todas las secciones' })).toHaveCount(0);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const first = nav.getByRole('link', { name: 'Resumen' });
  await expect(first).toBeFocused();
  await expect(first).toHaveCSS('outline-offset', '3px');
  await first.press('ArrowDown');
  await expect(nav.getByRole('link', { name: 'Movimientos' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(first).toBeFocused();
  expect(await nav.evaluate(element => element.scrollWidth)).toBe(await nav.evaluate(element => element.clientWidth));
  await page.keyboard.press('End');
  await expect(nav.getByRole('link', { name: 'Configuración' })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  await expect(page).toHaveURL(/\/review$/u);
});


test('resize to desktop preserves a focused menu destination without stealing outside focus', async ({ page, baseURL }) => {
  const blocked = await allowOnlyLocalReads(page, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/accounts');
  const nav = page.getByRole('navigation', navigation);
  const toggle = page.getByRole('button', { name: 'Todas las secciones' });
  await toggle.press('Enter');
  const goals = nav.getByRole('link', { name: 'Objetivos' });
  await goals.focus();
  await page.setViewportSize({ width: 1340, height: 900 });
  await expect(nav.getByRole('group')).toHaveCount(4);
  await expect(goals).toBeFocused();
  expect(await nav.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href'))))
    .toEqual(['/', '/movements', '/accounts', '/patrimony', '/budgets', '/planning', '/goals', '/reports',
      '/intelligence', '/review', '/assistant', '/settings']);
  await page.setViewportSize({ width: 390, height: 844 });
  await toggle.press('Enter');
  const title = page.getByRole('heading', { level: 1 });
  await title.focus();
  await page.setViewportSize({ width: 1340, height: 900 });
  await expect(nav.getByRole('group')).toHaveCount(4);
  await expect(title).toBeFocused();
  expect(blocked).toEqual([]);
});
