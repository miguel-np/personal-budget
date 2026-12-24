import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
});

test('movement search, pagination and section navigation preserve filters', async ({ page }) => {
  await page.goto('/movements');
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();
  await expect(page.getByText('Página 1 de 2')).toBeVisible();
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await expect(page.getByText('Página 2 de 2')).toBeVisible();
  await page.getByRole('button', { name: 'Anterior', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Buscar', exact: true }).fill('Supermercado sintético');
  await expect(page.getByText('Supermercado sintético')).toBeVisible();
  await expect(page.getByText('Ingreso sintético')).toHaveCount(0);
  const navigation = page.getByRole('navigation', { name: 'Secciones de la aplicación' });
  await navigation.getByRole('link', { name: 'Resumen', exact: true }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeVisible();
  await navigation.getByRole('link', { name: 'Movimientos', exact: true }).click();
  await expect(page).toHaveURL('/movements');
  await expect(page.getByRole('searchbox', { name: 'Buscar', exact: true })).toHaveValue('Supermercado sintético');
  await expect(page.getByText('Supermercado sintético')).toBeVisible();
  await expect(page.getByText('Ingreso sintético')).toHaveCount(0);
});

test('movement export previews all filtered rows before downloading CSV or JSON', async ({ page }) => {
  await page.goto('/movements');
  await page.getByRole('searchbox', { name: 'Buscar', exact: true }).fill('Supermercado sintético');
  await expect(page.getByText('Supermercado sintético')).toBeVisible();
  await page.getByRole('button', { name: 'Preparar exportación' }).click();
  const preview = page.getByRole('region', { name: 'Previsualización de exportación de movimientos' });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('1 movimiento');
  await expect(preview).toContainText('Todas las categorías');

  const csvPromise = page.waitForEvent('download');
  await preview.getByRole('button', { name: 'Descargar CSV' }).click();
  const csvDownload = await csvPromise;
  expect(csvDownload.suggestedFilename()).toMatch(/^movimientos-filtrados-\d{4}-\d{2}-\d{2}\.csv$/);
  await expect(page.locator('.movement-manager').getByRole('status')).toContainText('Descarga iniciada');

  const jsonPromise = page.waitForEvent('download');
  await preview.getByRole('button', { name: 'Descargar JSON' }).click();
  const jsonDownload = await jsonPromise;
  expect(jsonDownload.suggestedFilename()).toMatch(/^movimientos-filtrados-\d{4}-\d{2}-\d{2}\.json$/);

  const xlsxPromise = page.waitForEvent('download');
  await preview.getByRole('button', { name: 'Descargar Excel (XLSX)' }).click();
  const xlsxDownload = await xlsxPromise;
  expect(xlsxDownload.suggestedFilename()).toMatch(/^movimientos-filtrados-\d{4}-\d{2}-\d{2}\.xlsx$/);
});
