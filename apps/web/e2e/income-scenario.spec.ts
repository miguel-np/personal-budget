import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('estimates hypothetical monthly income without saving or changing financial data', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/planning');
  const panel = page.locator('#planning-extra-income');
  await panel.getByText('Simular una idea de ingresos extra', { exact: true }).press('Enter');
  const button = panel.getByRole('button', { name: 'Estimar sin guardar' });
  const price = panel.getByLabel('Precio por venta (€)');
  const sales = panel.getByLabel('Ventas al mes');
  const result = panel.getByRole('heading', { name: 'Estimación antes de impuestos' });
  await expect(button).toBeDisabled();
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.method() + ' ' + request.url());
  });
  await price.fill('12,345');
  await button.press('Enter');
  await expect(price).toBeFocused();
  await expect(price).toHaveAttribute('aria-invalid', 'true');
  await expect(result).toHaveCount(0);

  await price.fill('0');
  await sales.fill('4');
  await button.press('Enter');
  await expect(result).toBeFocused();
  await expect(panel.getByText('Faltan datos', { exact: true })).toHaveCount(3);
  await expect(panel.getByText(/^0,00\s*€$/u)).toBeVisible();

  await price.fill('12,50');
  await expect(result).toHaveCount(0);
  await panel.getByLabel('Coste por venta (€)').fill('2,75');
  await panel.getByLabel('Costes fijos al mes (€)').fill('2,50');
  await panel.getByLabel('Coste inicial, una sola vez (€)').fill('50');
  await button.press('Enter');
  await expect(result).toBeFocused();
  await expect(panel.getByText(/^36,50\s*€$/u)).toBeVisible();
  await expect(panel.getByText(/^-13,50\s*€$/u)).toBeVisible();
  for (const theme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  expect(writes).toEqual([]);

  await page.reload();
  await panel.getByText('Simular una idea de ingresos extra', { exact: true }).press('Enter');
  await expect(price).toHaveValue('');
  await expect(result).toHaveCount(0);
});
