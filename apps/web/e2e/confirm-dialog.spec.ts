import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';

test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

test('bulk categorization previews all eligible rows and confirms a reported outcome', async ({ page, request }) => {
  await page.goto('/movements');
  await page.getByRole('checkbox', { name: 'Seleccionar Supermercado sintético' }).check();
  await page.getByLabel('Categoría de gasto para el lote').selectOption('synthetic-restaurants');
  await page.getByRole('button', { name: 'Previsualizar lote' }).click();
  await expect(page.locator('.movement-actions-toolbar').getByRole('status')).toContainText('todavía no se ha modificado ningún movimiento');
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).categoryWrites).toBe(0);
  await page.getByRole('button', { name: 'Confirmar lote' }).click();
  const cancelDialog = page.getByRole('alertdialog', { name: /Cambiar la categoría de/ });
  await expect(cancelDialog.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await cancelDialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(cancelDialog).toHaveCount(0);
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).categoryWrites).toBe(0);
  await page.getByRole('button', { name: 'Confirmar lote' }).click();
  const escapeDialog = page.getByRole('alertdialog', { name: /Cambiar la categoría de/ });
  await expect(escapeDialog.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(escapeDialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirmar lote' })).toBeFocused();
  await page.getByRole('button', { name: 'Confirmar lote' }).click();
  await page.getByRole('alertdialog', { name: /Cambiar la categoría de/ }).getByRole('button', { name: 'Cambiar categoría' }).click();
  await expect(page.locator('.movement-operation-notice')).toContainText('Se ha confirmado la categoría de 1 movimiento en Actual Budget');
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.categoryWrites).toBe(1);
  expect(state.lastCommittedChanges).toEqual([{ transactionId: 'synthetic-tx-1', categoryId: 'synthetic-restaurants' }]);
});
