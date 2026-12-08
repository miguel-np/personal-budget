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
  const cancelDialog = page.getByRole('alertdialog', { name: '¿Cambiar la categoría de 1 movimiento?' });
  const semantics = await cancelDialog.evaluate((element) => {
    const dialog = element as HTMLDialogElement;
    const titleId = dialog.getAttribute('aria-labelledby');
    const descriptionId = dialog.getAttribute('aria-describedby');
    return {
      isModal: dialog.matches(':modal'),
      title: titleId ? dialog.ownerDocument.getElementById(titleId)?.textContent?.trim() ?? '' : '',
      description: descriptionId ? dialog.ownerDocument.getElementById(descriptionId)?.textContent?.trim() ?? '' : '',
    };
  });
  expect(semantics.isModal).toBe(true);
  expect(semantics.title).toBe('¿Cambiar la categoría de 1 movimiento?');
  expect(semantics.description).toContain('Se aplicará «Restaurantes sintéticos» a 1 gasto.');
  const cancelButton = cancelDialog.getByRole('button', { name: 'Cancelar', exact: true });
  const confirmButton = cancelDialog.getByRole('button', { name: 'Cambiar categoría', exact: true });
  await expect(cancelButton).toBeFocused();
  await expect(confirmButton).toBeVisible();
  await expect(cancelDialog.locator('button')).toHaveCount(2);
  await page.keyboard.press('Tab');
  await expect(confirmButton).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cancelButton).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(confirmButton).toBeFocused();
  await cancelButton.click();
  await expect(cancelDialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirmar lote' })).toBeFocused();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).categoryWrites).toBe(0);
  await page.getByRole('button', { name: 'Confirmar lote' }).click();
  const escapeDialog = page.getByRole('alertdialog', { name: '¿Cambiar la categoría de 1 movimiento?' });
  await expect(escapeDialog.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(escapeDialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirmar lote' })).toBeFocused();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).categoryWrites).toBe(0);
  await page.getByRole('button', { name: 'Confirmar lote' }).click();
  await page.getByRole('alertdialog', { name: '¿Cambiar la categoría de 1 movimiento?' }).getByRole('button', { name: 'Cambiar categoría' }).click();
  const outcome = page.locator('.movement-operation-notice');
  await expect(outcome).toHaveAttribute('role', 'status');
  await expect(outcome).toContainText('Se ha confirmado la categoría de 1 movimiento en Actual Budget');
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.categoryWrites).toBe(1);
  expect(state.lastCommittedChanges).toEqual([{ transactionId: 'synthetic-tx-1', categoryId: 'synthetic-restaurants' }]);
});
