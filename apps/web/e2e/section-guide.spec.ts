import { expect, test, type Page } from '@playwright/test';

const guideKey = 'personal-budget:guide:v1';
const guideName = 'Guía de uso';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

async function onlyLocalReads(page: Page, baseURL: string | undefined) {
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

for (const [width, height, colorScheme] of [[320, 640, 'dark'], [390, 844, 'light'], [768, 900, 'dark'], [1280, 720, 'light'], [1440, 900, 'light']] as const) {
  test.describe('optional guide at ' + width + 'px', () => {
    test.use({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce' });

    test('keeps focus, pauses, resumes, opens the real section and never writes financial data', async ({ page, baseURL }, testInfo) => {
      const blocked = await onlyLocalReads(page, baseURL);
      await page.goto('/');
      const opener = page.getByRole('button', { name: guideName, exact: true });
      const guide = page.getByRole('region', { name: guideName, exact: true });
      await expect(opener).toHaveAttribute('aria-expanded', 'false');
      await expect(guide).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      await opener.press('Enter');
      const firstTitle = guide.getByRole('heading', { name: 'Entiende tu dinero' });
      await expect(firstTitle).toBeFocused();
      await expect(firstTitle).toBeInViewport({ ratio: 1 });
      await expect(guide.getByText('Paso 1 de 12', { exact: true })).toBeInViewport({ ratio: 1 });
      if (width === 320 || width === 1280) await testInfo.attach('guide-open-' + width, { body: await page.screenshot(), contentType: 'image/png' });
      await guide.getByRole('button', { name: 'Siguiente' }).press('Enter');
      await expect(guide.getByRole('heading', { name: 'Comprueba un movimiento' })).toBeFocused();
      await expect(guide.getByText('Paso 2 de 12', { exact: true })).toBeVisible();
      for (const control of await guide.locator('button, a').all()) {
        const area = (await control.boundingBox())!;
        expect(area.width).toBeGreaterThanOrEqual(44);
        expect(area.height).toBeGreaterThanOrEqual(44);
      }
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await expect(opener).toBeFocused();
      await expect(guide).toHaveCount(0);
      await page.reload();
      await opener.press('Enter');
      await expect(guide.getByText('Paso 2 de 12', { exact: true })).toBeVisible();
      await guide.getByRole('link', { name: 'Abrir Movimientos' }).press('Enter');
      await expect(page).toHaveURL(/\/movements$/u);
      await expect(page.getByRole('heading', { level: 1, name: 'Movimientos' })).toBeFocused();
      await expect(guide).toHaveCount(0);
      await opener.press('Enter');
      await expect(guide.getByText('Paso 2 de 12', { exact: true })).toBeVisible();
      await guide.getByRole('button', { name: 'Omitir guía' }).click();
      await expect(opener).toBeFocused();
      await opener.press('Enter');
      await expect(guide.getByText('Dejaste la guía para otro momento.')).toBeVisible();
      await guide.getByRole('button', { name: 'Retomar guía' }).click();
      await expect(guide.getByText('Paso 2 de 12', { exact: true })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Secciones de la aplicación' }).getByRole('link')).toHaveCount(12);
      expect(blocked).toEqual([]);
    });
  });
}

test('finishes every step and restarts from the first without changing the current page', async ({ page, baseURL }) => {
  const blocked = await onlyLocalReads(page, baseURL);
  await page.goto('/settings');
  const opener = page.getByRole('button', { name: guideName, exact: true });
  const guide = page.getByRole('region', { name: guideName, exact: true });
  await opener.click();
  const routes = ['/', '/movements', '/accounts', '/budgets', '/planning', '/goals', '/reports', '/intelligence', '/review', '/patrimony', '/assistant', '/settings'];
  for (const [index, path] of routes.entries()) {
    await expect(guide.getByText('Paso ' + (index + 1) + ' de 12', { exact: true })).toBeVisible();
    await expect(guide.getByRole('link')).toHaveAttribute('href', path);
    if (index < routes.length - 1) await guide.getByRole('button', { name: 'Siguiente' }).click();
  }
  await guide.getByRole('button', { name: 'Terminar guía' }).click();
  await expect(guide.getByText('Has terminado la guía.')).toBeVisible();
  await guide.getByRole('button', { name: 'Pausar guía' }).click();
  await page.reload();
  await opener.click();
  await expect(guide.getByText('Has terminado la guía.')).toBeVisible();
  await guide.getByRole('button', { name: 'Empezar de nuevo' }).click();
  await expect(guide.getByText('Paso 1 de 12', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/settings$/u);
  expect(blocked).toEqual([]);
});

test('rejects invalid local progress rather than interpreting it as completion', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ version: 1, status: 'completed', step: 999 })), guideKey);
  await page.goto('/');
  await page.getByRole('button', { name: guideName, exact: true }).click();
  await expect(page.getByRole('region', { name: guideName, exact: true }).getByText('Paso 1 de 12', { exact: true })).toBeVisible();
});

test('keeps progress while navigating if browser storage cannot save it', async ({ page }) => {
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('Storage disabled', 'SecurityError');
      setItem.call(this, name, value);
    };
  }, guideKey);
  await page.goto('/');
  const opener = page.getByRole('button', { name: guideName, exact: true });
  const guide = page.getByRole('region', { name: guideName, exact: true });
  await opener.click();
  await guide.getByRole('button', { name: 'Siguiente' }).click();
  await guide.getByRole('link', { name: 'Abrir Movimientos' }).click();
  await expect(page).toHaveURL(/\/movements$/u);
  await opener.click();
  await expect(guide.getByText('Paso 2 de 12', { exact: true })).toBeVisible();
  await expect(guide.getByText('El progreso se conserva hasta que recargues o cierres esta pestaña.')).toBeVisible();
});

test('opening the section already displayed closes the guide and moves focus to the content', async ({ page }) => {
  await page.goto('/');
  const opener = page.getByRole('button', { name: guideName, exact: true });
  const guide = page.getByRole('region', { name: guideName, exact: true });
  await opener.click();
  const url = page.url();
  await guide.getByRole('link', { name: 'Abrir Resumen' }).press('Enter');
  await expect(guide).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Resumen financiero', level: 1 })).toBeFocused();
  expect(page.url()).toBe(url);
});
