import { expect, test } from '@playwright/test';

const inventory = '/api/v1/wealth';
const documents = '/api/v1/documents';
const summary = '/api/v1/wealth/summary';
const scope = [inventory, documents, summary];
const linkContext = 'a'.repeat(64);
const replies = {
  [inventory]: { version: 1, settings: { staleAfterDays: 180, includeOffBudgetAccounts: false }, accountClassifications: [], assets: [] },
  [documents]: [],
  [summary]: { asOfDate: '2026-01-30', currency: 'EUR', status: 'available', netWorthMinor: 124500, actual: { netWorthMinor: 124500, accountCount: 1 }, external: { assetsMinor: 0, liabilitiesMinor: 0 }, liquidity: { cashLikeExternalMinor: 0 }, warnings: [] },
};

test.beforeEach(async ({ request }) => {
  const response = await request.post('http://127.0.0.1:3000/__test__/reset');
  expect(response.ok()).toBe(true);
});

for (const failing of [inventory, documents] as const) {
  test(`Patrimony retries the section for ${failing} and preserves the other sections at 320px`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    const recorded: string[] = [];
    let fail = true;
    await page.route('**/api/**', async route => {
      const current = route.request();
      const path = new URL(current.url()).pathname;
      if (current.method() !== 'GET') {
        recorded.push(current.method() + ' ' + path);
        await route.abort();
      } else if (scope.includes(path)) {
        recorded.push('GET ' + path);
        if (path === failing && fail) await route.fulfill({ status: 503, json: {} });
        else await route.fulfill({ json: { data: replies[path as keyof typeof replies], ...(path === documents ? { linkContext } : {}) } });
      } else await route.continue();
    });

    await page.goto('/patrimony');
    const netWorth = page.getByRole('heading', { name: 'Patrimonio neto en EUR' });
    const healthy = failing === inventory
      ? page.getByRole('heading', { name: 'No hay justificantes en esta vista' })
      : page.getByRole('heading', { name: 'Activos y pasivos externos (0)' });
    const retry = page.getByRole('button', { name: failing === inventory ? 'Reintentar inventario' : 'Reintentar justificantes' });
    await expect(retry).toBeEnabled();
    await expect(netWorth).toBeVisible();
    await expect(healthy).toBeVisible();
    recorded.length = 0;
    await retry.press('Enter');
    await expect(retry).toBeEnabled();
    await expect(retry).toBeFocused();
    const expected = failing === inventory ? [inventory, summary] : [documents];
    expect(recorded.sort()).toEqual(expected.map(path => 'GET ' + path).sort());
    await expect(netWorth).toBeVisible();
    await expect(healthy).toBeVisible();

    fail = false;
    await retry.press('Enter');
    const recovered = page.getByRole('heading', { name: failing === inventory ? 'Activos y pasivos externos (0)' : 'Justificantes y contratos' });
    await expect(recovered).toBeFocused();
    await expect(netWorth).toBeVisible();
    await expect(healthy).toBeVisible();
    expect(recorded.sort()).toEqual([...expected, ...expected].map(path => 'GET ' + path).sort());
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}

for (const initialSummaryFails of [false, true]) {
  test(`Inventory and consolidated value recover together, initial consolidated failure: ${initialSummaryFails}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    let mode: 'initial' | 'reject-summary' | 'recover' = 'initial';
    let releaseSummary: () => void = () => undefined;
    const waitForRelease = new Promise<void>(resolve => { releaseSummary = resolve; });
    const recorded: string[] = [];
    await page.route('**/api/**', async route => {
      const current = route.request();
      const path = new URL(current.url()).pathname;
      if (current.method() !== 'GET') {
        recorded.push(current.method() + ' ' + path);
        await route.abort();
        return;
      }
      if (!scope.includes(path)) { await route.continue(); return; }
      recorded.push(path);
      if ((mode === 'initial' && (path === inventory || (path === summary && initialSummaryFails)))
        || (mode === 'reject-summary' && path === summary)) {
        await route.fulfill({ status: 503, json: {} });
        return;
      }
      if (mode === 'recover' && path === summary) {
        await waitForRelease;
        await route.fulfill({ json: { data: { ...replies[summary], currency: 'EUR', netWorthMinor: 330000 } } });
        return;
      }
      await route.fulfill({ json: { data: replies[path as keyof typeof replies], ...(path === documents ? { linkContext } : {}) } });
    });
    try {
      await page.goto('/patrimony');
      const retry = page.getByRole('button', { name: 'Reintentar inventario' });
      const heading = page.getByRole('heading', { name: 'Activos y pasivos externos (0)' });
      const healthy = page.getByRole('heading', { name: 'No hay justificantes en esta vista' });
      const value = page.locator('.wealth-net-worth');
      await expect(retry).toBeEnabled();
      await expect(healthy).toBeVisible();
      if (initialSummaryFails) await expect(value).toHaveCount(0);
      else await expect(value).toContainText('1245');
      recorded.length = 0;

      mode = 'reject-summary';
      await retry.press('Enter');
      await expect(retry).toBeEnabled();
      await expect(retry).toBeFocused();
      await expect(heading).toHaveCount(0);
      expect(recorded.sort()).toEqual([inventory, summary]);
      recorded.length = 0;

      mode = 'recover';
      const inventoryResponse = page.waitForResponse(response => new URL(response.url()).pathname === inventory && response.ok());
      await retry.press('Enter');
      await inventoryResponse;
      await expect(page.getByRole('button', { name: 'Reintentando…' })).toBeFocused();
      await expect(heading).toHaveCount(0);
      if (initialSummaryFails) await expect(value).toHaveCount(0);
      else await expect(value).toContainText('1245');
      await expect(healthy).toBeVisible();

      releaseSummary();
      await expect(heading).toBeFocused();
      await expect(value).toContainText('3300');
      await expect(healthy).toBeVisible();
      expect(recorded.sort()).toEqual([inventory, summary]);
    } finally {
      releaseSummary();
    }
  });
}
