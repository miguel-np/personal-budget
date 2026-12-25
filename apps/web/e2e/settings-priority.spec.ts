import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('active budget and account and currency preferences precede service diagnostics', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const writes: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.goto('/settings');
  const appearance = page.getByRole('heading', { name: 'Apariencia y formato regional' });
  const budget = page.getByRole('heading', { name: 'Presupuesto local activo' });
  const scope = page.getByRole('heading', { name: 'Cuentas incluidas', exact: true });
  const currency = page.getByRole('heading', { name: 'Divisa de análisis y conversiones' });
  const diagnostics = page.getByRole('heading', { name: 'Estado de los servicios' });
  for (const locator of [appearance, budget, scope, currency, diagnostics]) await expect(locator).toBeVisible();
  expect(await page.evaluate(() => {
    const ids = ['settings-appearance', 'budget-switcher-heading', 'account-scope-heading', 'settings-currency', 'settings-services', 'settings-privacy', 'settings-backup'];
    const nodes = ids.map(id => document.getElementById(id)!);
    return nodes.slice(1).every((node, index) => Boolean(nodes[index]!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
  })).toBe(true);
  expect((await budget.boundingBox())!.y).toBeLessThan((await scope.boundingBox())!.y);
  expect((await scope.boundingBox())!.y).toBeLessThan((await currency.boundingBox())!.y);
  expect((await currency.boundingBox())!.y).toBeLessThan((await diagnostics.boundingBox())!.y);
  const navigation = page.getByRole('navigation', { name: 'Secciones de configuración' });
  for (const [label, heading] of [['Cuentas del análisis', scope], ['Divisa', currency], ['Servicios', diagnostics]] as const) {
    await navigation.getByRole('link', { name: label, exact: true }).press('Enter');
    await expect(heading).toBeFocused();
  }
  await expect(page.getByRole('button', { name: 'Actualizar diagnóstico' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Estado de los datos financieros' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Copias de seguridad y restauración' })).toBeVisible();
  for (const [width, theme] of [[320, 'light'], [1280, 'dark']] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  expect(writes).toEqual([]);
});
