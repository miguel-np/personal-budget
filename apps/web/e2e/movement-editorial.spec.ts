import { expect, test } from '@playwright/test';

test('movement actions and ledger remain usable by keyboard on a narrow screen', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/movements');
  const registrar = page.getByRole('button', { name: 'Registrar movimiento' });
  await registrar.focus();
  await page.keyboard.press('Enter');
  const close = page.getByRole('button', { name: 'Cerrar formulario' });
  await expect(close).toHaveAttribute('aria-expanded', 'true');
  await close.focus();
  await page.keyboard.press('Enter');
  await expect(registrar).toHaveAttribute('aria-expanded', 'false');
  const ledger = page.getByRole('region', { name: /Movimientos paginados/ });
  await ledger.focus();
  await expect(ledger).toBeFocused();
  await expect(ledger.getByRole('table', { name: 'Movimientos de la página actual' })).toBeVisible();
  const scopeLink = page.getByRole('link', { name: 'Cambiar cuentas del análisis' });
  await scopeLink.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
