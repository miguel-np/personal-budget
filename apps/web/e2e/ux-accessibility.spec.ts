import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';

test.beforeEach(async ({ request }) => {
  await request.post(fixtureApi + '/__test__/reset');
});

test('category distribution exposes the exact values in an accessible table', async ({ page }) => {
  await page.goto('/');
  const disclosure = page.locator('.chart-data-disclosure').first();
  const toggle = disclosure.locator('summary');
  await expect(toggle).toHaveText('Ver datos en tabla');
  await toggle.click();

  const table = disclosure.getByRole('table');
  await expect(table.getByRole('columnheader', { name: 'Categoría' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: /Importe/ })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Operaciones' })).toBeVisible();
  await expect(table.locator('caption')).toContainText('Gastos por categoría para el periodo');
  await expect(table.locator('tbody tr').first()).toBeVisible();
});

test('financial form groups are named and import mapping stays read-only before preview', async ({ page, request }) => {
  await page.goto('/planning');
  await expect(page.getByRole('group', { name: 'Parámetros del escenario' })).toBeVisible();

  await page.goto('/goals');
  await expect(page.getByRole('group', { name: 'Datos del objetivo' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Datos del compromiso' })).toBeVisible();

  await page.goto('/movements');
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();
  await page.getByRole('button', { name: 'Editar', exact: true }).first().click();
  await expect(page.getByRole('group', { name: 'Datos del movimiento' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();

  await page.getByRole('button', { name: 'Importar CSV / OFX' }).click();
  await expect(page.getByRole('group', { name: 'Archivo, cuenta y formato' })).toBeVisible();
  await page.getByLabel('Archivo CSV u OFX').setInputFiles({
    name: 'movimientos-sinteticos.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Fecha;Concepto;Importe\n2026-10-12;Compra sintética;-12,34', 'utf8'),
  });
  await expect(page.getByRole('group', { name: 'Asignar columnas del archivo' })).toBeVisible();

  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});
