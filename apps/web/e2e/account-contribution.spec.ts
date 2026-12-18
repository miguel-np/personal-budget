import { expect, test } from '@playwright/test';

const valid = {
  id: 'synthetic-valid', name: 'Cuenta sintética válida', closed: false, offBudget: false, classification: 'asset',
  currencyCode: 'EUR', nativeCurrencyCode: 'EUR', currentBalanceMinor: 12345, displayBalanceMinor: 12345, displayCurrency: 'EUR',
};
const other = {
  id: 'synthetic-other', name: 'Segunda cuenta sintética', closed: false, offBudget: false, classification: 'asset',
  currencyCode: 'GBP', nativeCurrencyCode: 'GBP', currentBalanceMinor: 5000, displayBalanceMinor: 5800, displayCurrency: 'EUR',
};

const cases = [
  { secondary: { ...other, classification: null }, status: 'No disponible', reason: /clasificación fiable.*1 cuenta/u },
  { secondary: { ...other, displayBalanceMinor: null }, status: 'Incompleto', reason: /conversión válida a EUR para 1 cuenta/u },
  { secondary: other, status: 'Completo', reason: null },
] as const;
test.use({ viewport: { width: 320, height: 900 }, reducedMotion: 'reduce' });

for (const { secondary, status, reason } of cases) {
  test('account contribution follows the global calculation: ' + status, async ({ page, baseURL }) => {
    const blocked: string[] = [];
    await page.route('**/api/v1/budgets', route => route.fulfill({ json: { data: [{ key: 'synthetic-budget', name: 'Presupuesto sintético', active: true }] } }));
    await page.route('**/api/v1/preferences/app', route => route.fulfill({ json: {
      data: { theme: 'system', locale: 'es-ES', setupCompleted: true, analysisHistoryMonths: 12 },
    } }));
    await page.route('**/api/v1/preferences/accounts', route => route.fulfill({ json: { data: {
      mode: 'all', accountIds: [], activeAccountIds: [valid.id, other.id], accountNames: [valid.name, other.name], label: 'Todas las cuentas abiertas (2)',
    } } }));
    await page.route('**/api/v1/accounts', route => route.fulfill({ json: { data: [valid, secondary] } }));
    await page.route('**/*', route => {
      const match = route.request();
      const target = new URL(match.url());
      if (target.origin !== new URL(baseURL!).origin || match.method() !== 'GET') {
        blocked.push(match.method() + ' ' + target.pathname);
        return route.abort();
      }
      return route.fallback();
    });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/accounts');
    const netWorth = page.getByRole('article', { name: 'Patrimonio neto' });
    const goodRow = page.getByRole('article', { name: valid.name, exact: true });
    const otherRow = page.getByRole('article', { name: other.name, exact: true });
    for (const row of [goodRow, otherRow]) await row.locator('summary').press('Enter');

    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(netWorth.locator('.status-chip')).toHaveText(status);
      await expect(goodRow.locator('.account-ledger-balance')).toContainText(/123,45\s*€/u);
      if (reason) {
        await expect(netWorth.locator('.net-worth-reasons')).toContainText(reason);
        await expect(netWorth.locator('.net-worth-value')).toHaveCount(0);
        for (const row of [goodRow, otherRow]) {
          const detail = row.locator('.account-ledger-detail');
          await expect(detail).toContainText('Contribución no mostrada');
          await expect(detail).toContainText('consulta el resumen de patrimonio');
          await expect(detail).not.toContainText(/pendiente|activo\/pasivo|saldo convertido válido/u);
        }
        await expect(goodRow.locator('.account-ledger-detail')).not.toContainText(/123,45/u);
      } else {
        await expect(netWorth.locator('.net-worth-value')).toHaveText(/181,45\s*€/u);
        await expect(goodRow.locator('.account-ledger-detail')).toContainText(/123,45\s*€/u);
        await expect(otherRow.locator('.account-ledger-detail')).toContainText(/58,00\s*€/u);
      }
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    }
    expect(blocked).toEqual([]);
  });
}
