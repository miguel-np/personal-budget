import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

test('movement editor previews validated changes before writing to Actual', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/movements');
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();

  const edit = page.locator('[data-transaction-edit="synthetic-tx-1"]');
  await edit.focus();
  await page.keyboard.press('Enter');

  const dialog = page.getByRole('dialog', { name: 'Revisar cambios' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Fecha', { exact: true })).toBeFocused();

  // The first and last controls wrap in both directions; Escape closes without writing.
  await dialog.getByRole('button', { name: 'Cerrar' }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Previsualizar cambios' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Cerrar' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).transactionWrites).toBe(0);

  // Re-open from the restored trigger and exercise the explicit preview/commit path.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  const amount = dialog.getByLabel('Importe del registro');
  const preview = dialog.getByRole('heading', { name: 'Previsualización — todavía sin guardar' });
  await amount.fill('no válido');
  await amount.press('Enter');
  await expect(preview).toHaveCount(0);
  await amount.fill('-26,00');
  await amount.press('Enter');
  await expect(preview).toBeFocused();
  await expect(preview).toBeInViewport();
  await page.keyboard.press('Enter');
  await amount.press('Enter');
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).transactionWrites).toBe(0);
  await amount.fill('-30,00');
  await expect(dialog.getByRole('button', { name: 'Confirmar y guardar' })).toHaveCount(0);
  await amount.press('Enter');
  await expect(preview).toBeFocused();
  const gate = Promise.withResolvers<void>();
  let attempts = 0;
  await page.route('**/api/v1/transactions/synthetic-tx-1', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    attempts += 1;
    await gate.promise;
    return route.continue();
  });
  try {
    await dialog.getByRole('button', { name: 'Confirmar y guardar' }).press('Enter');
    await expect(dialog.getByRole('button', { name: 'Guardando…' })).toBeDisabled();
    await page.keyboard.press('Enter');
    await expect.poll(() => attempts).toBe(1);
  } finally { gate.resolve(); }
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.movement-operation-notice')).toContainText('Cambios validados y verificados en Actual Budget');
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(1);
  expect(state.lastTransactionUpdate).toMatchObject({
    transactionId: 'synthetic-tx-1',
    fields: ['amount'],
    changes: { amount: -3000 },
  });
});
