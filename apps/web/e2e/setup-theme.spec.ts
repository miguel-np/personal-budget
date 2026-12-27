import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 320, height: 780 }, colorScheme: 'light', reducedMotion: 'reduce' });

test.beforeEach(async ({ page }) => {
  await page.route('**/ready', (route) => route.fulfill({ json: { status: 'ready' } }));
  await page.route('**/api/v1/budgets', (route) => route.fulfill({
    json: { data: [{ key: 'synthetic-budget', name: 'Presupuesto sintético', active: true }] },
  }));
});

async function trackLocalReads(page: Page, baseURL: string | undefined) {
  const localOrigin = new URL(baseURL!).origin;
  const reads: string[] = [];
  const blocked: string[] = [];
  await page.route('**/*', async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (origin !== localOrigin || method !== 'GET') {
      blocked.push(method + ' ' + pathname);
      return route.abort();
    }
    if (pathname === '/ready' || pathname.startsWith('/api/')) reads.push(pathname);
    return route.fallback();
  });
  return { reads, blocked };
}

async function expectVisibleTheme(page: Page, theme: 'light' | 'dark') {
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', theme);
  await expect(root).toHaveCSS('color-scheme', theme);
  await expect(root).toHaveCSS('background-color', theme === 'light' ? 'rgb(245, 247, 251)' : 'rgb(10, 16, 27)');
  expect(await root.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}

test('initial screens follow the system with discovery only and no financial reads before activation', async ({ page, baseURL }) => {
  await page.route('**/api/v1/budgets', (route) => route.fulfill({ json: { data: [] } }));
  let releaseReady!: () => void;
  const readiness = new Promise<void>((resolve) => { releaseReady = resolve; });
  await page.route('**/ready', async (route) => { await readiness; await route.fallback(); });
  const { reads, blocked } = await trackLocalReads(page, baseURL);
  await page.goto('/setup', { waitUntil: 'domcontentloaded' });
  await expect.poll(() => reads).toEqual(['/ready']);
  await expectVisibleTheme(page, 'light');
  releaseReady();

  await expect(page.getByRole('heading', { name: 'Elige tu presupuesto' })).toBeVisible();
  expect(reads).toEqual(['/ready', '/api/v1/budgets', '/api/v1/budgets/existing']);
  await expectVisibleTheme(page, 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectVisibleTheme(page, 'dark');
  expect(blocked).toEqual([]);
});

test('the first-run wizard follows system changes with no writes', async ({ page, baseURL }) => {
  await page.route('**/api/v1/preferences/app', (route) => route.fulfill({ json: {
    data: { theme: 'system', locale: 'es-ES', setupCompleted: false, analysisHistoryMonths: 12 },
  } }));
  const { reads, blocked } = await trackLocalReads(page, baseURL);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Bienvenido a Personal Budget' })).toBeVisible();
  await expectVisibleTheme(page, 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectVisibleTheme(page, 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expectVisibleTheme(page, 'light');
  expect(reads.slice(0, 2)).toEqual(['/ready', '/api/v1/budgets']);
  expect(reads).not.toContain('/api/v1/reports/summary');
  expect(blocked).toEqual([]);
});

test('reopening initial setup from settings preserves the budget theme', async ({ page, baseURL }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route('**/api/v1/preferences/app', (route) => route.fulfill({ json: {
    data: { theme: 'light', locale: 'es-ES', setupCompleted: true, analysisHistoryMonths: 12 },
  } }));
  const { reads, blocked } = await trackLocalReads(page, baseURL);
  await page.goto('/settings');
  const review = page.getByRole('link', { name: 'Revisar configuración inicial' });
  await expect(review).toBeVisible();
  await expectVisibleTheme(page, 'light');
  reads.length = 0;
  await review.press('Enter');
  await expect(page.getByRole('heading', { name: 'Personaliza tu análisis' })).toBeVisible();
  await expectVisibleTheme(page, 'light');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectVisibleTheme(page, 'light');
  expect(reads.slice(0, 2)).toEqual(['/ready', '/api/v1/budgets']);
  expect(reads.filter((path) => path === '/api/v1/preferences/app')).toHaveLength(1);
  expect(reads).not.toContain('/api/v1/reports/summary');
  await page.getByRole('button', { name: 'Volver a Configuración' }).press('Enter');
  await expect(review).toBeVisible();
  await expectVisibleTheme(page, 'light');
  expect(blocked).toEqual([]);
});
