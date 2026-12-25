import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const inventory = '/api/v1/wealth';
const documents = '/api/v1/documents';
const summary = '/api/v1/wealth/summary';
const scope = [inventory, documents, summary];
const replies = {
  [inventory]: { version: 1, settings: { staleAfterDays: 180, includeOffBudgetAccounts: false }, accountClassifications: [], assets: [] },
  [documents]: [],
  [summary]: {
    asOfDate: '2026-12-14', currency: 'EUR', status: 'incomplete', netWorthMinor: null,
    actual: { netWorthMinor: null, assetsMinor: 0, liabilitiesMinor: 0, accountCount: 3 },
    external: { netWorthMinor: null, assetsMinor: 0, liabilitiesMinor: 0, itemCount: 2 },
    liquidity: { cashLikeExternalMinor: 0 }, warnings: ['Una valoración pendiente.'],
  },
};

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

for (const moveFocus of [false, true]) {
  test('a failed consolidated wealth query has its own recovery, focus moved: ' + moveFocus, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.emulateMedia({ colorScheme: moveFocus ? 'light' : 'dark' });
    const recorded: string[] = [];
    let recover = false;
    const { promise: waitForSummary, resolve: releaseSummary } = Promise.withResolvers<void>();
    await page.route('**/api/**', async (route) => {
      const current = route.request();
      const path = new URL(current.url()).pathname;
      if (current.method() !== 'GET') {
        recorded.push(current.method() + ' ' + path);
        return route.abort();
      }
      if (!scope.includes(path)) return route.fallback();
      recorded.push('GET ' + path);
      if (path === summary) {
        if (!recover) return route.fulfill({ status: 503, json: { error: { code: 'SYNTHETIC_UNAVAILABLE', message: 'No se pudo consultar el patrimonio consolidado.' } } });
        await waitForSummary;
      }
      await route.fulfill({ json: { data: replies[path as keyof typeof replies] } });
    });
    try {
      await page.goto('/patrimony');
      const inventoryHeading = page.getByRole('heading', { name: 'Activos y pasivos externos (0)' });
      const healthyDocuments = page.getByRole('heading', { name: 'No hay justificantes en esta vista' });
      await expect(inventoryHeading).toBeVisible();
      await expect(healthyDocuments).toBeVisible();
      await expect(page.getByRole('button', { name: 'Reintentar inventario' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Reintentar justificantes' })).toHaveCount(0);
      const error = page.getByRole('alert').filter({ hasText: 'No se ha podido consultar el patrimonio consolidado' });
      const retry = error.getByRole('button', { name: 'Reintentar patrimonio', exact: true });
      await expect(error).toBeVisible();
      await expect(retry).toBeEnabled();
      await expect(page.getByText('Cobertura incompleta', { exact: true })).toHaveCount(0);
      await page.getByText('Añadir un justificante', { exact: true }).press('Enter');
      const draft = page.getByLabel('Nombre visible');
      await draft.fill('Justificante pendiente');
      recorded.length = 0;
      await retry.press('Enter');
      await expect(retry).toBeEnabled();
      await expect(retry).toBeFocused();
      await expect(error).toContainText('No se ha podido consultar el patrimonio consolidado');
      expect(recorded).toEqual(['GET ' + summary]);
      await expect(inventoryHeading).toBeVisible();
      await expect(healthyDocuments).toBeVisible();
      await expect(draft).toHaveValue('Justificante pendiente');

      recover = true;
      const started = page.waitForRequest((request) => new URL(request.url()).pathname === summary);
      await retry.press('Enter');
      await started;
      await expect(error.getByRole('button', { name: 'Reintentando…' })).toBeVisible();
      if (moveFocus) await draft.focus();
      else await expect(error.getByRole('button', { name: 'Reintentando…' })).toBeFocused();
      releaseSummary();
      const headline = page.getByRole('heading', { name: 'Patrimonio neto en EUR', exact: true });
      await expect(headline).toBeVisible();
      await expect(error).toHaveCount(0);
      await expect(page.locator('.wealth-net-worth')).toHaveText('No disponible');
      await expect(page.getByText('Cobertura incompleta', { exact: true })).toBeVisible();
      await expect(page.getByText('Una valoración pendiente.', { exact: true })).toBeVisible();
      await expect(page.locator('.wealth-composition .signed-amount-bar')).toHaveCount(0);
      if (moveFocus) await expect(draft).toBeFocused();
      else await expect(headline).toBeFocused();
      await expect(inventoryHeading).toBeVisible();
      await expect(healthyDocuments).toBeVisible();
      await expect(draft).toHaveValue('Justificante pendiente');
      expect(recorded).toEqual(['GET ' + summary, 'GET ' + summary]);
      for (const width of [320, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    } finally { releaseSummary(); }
  });
}
