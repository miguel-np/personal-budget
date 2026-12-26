import { expect, test } from '@playwright/test';
import { syntheticOfx } from './fixtures/synthetic-ofx.js';

const fixtureApi = 'http://127.0.0.1:3000';

test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

test('OFX hides CSV settings and changing file format requires a new preview', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).press('Enter');
  const file = page.getByLabel('Archivo CSV, OFX o QFX compatible');
  const account = page.getByLabel('Cuenta destino');
  const delimiter = page.getByLabel('Delimitador');
  const decimal = page.getByLabel('Separador decimal');
  const date = page.getByLabel('Formato de fecha');
  const sign = page.getByLabel('Signo del importe');
  const preview = page.getByRole('button', { name: 'Validar y previsualizar' });
  const confirm = page.getByRole('button', { name: /Confirmar importación/ });

  await decimal.selectOption('.');
  await date.selectOption('iso');
  await file.setInputFiles({
    name: 'extracto-sintetico.ofx',
    mimeType: 'application/x-ofx',
    buffer: syntheticOfx(),
  });
  await expect(page.getByRole('region', { name: 'Resumen de validación del extracto OFX' })).toBeVisible();
  for (const field of [delimiter, decimal, date, sign]) await expect(field).toHaveCount(0);
  await expect(file).toBeVisible();
  await account.selectOption('synthetic-account-1');
  await preview.press('Enter');
  await expect(page.getByRole('cell', { name: 'Compra sintetica' })).toBeVisible();
  await expect(confirm).toBeEnabled();

  await file.setInputFiles({
    name: 'extracto-sintetico.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('date;description;amount\n2026-10-12;Movimiento CSV;12.50\n'),
  });
  await expect(page.getByText('extracto-sintetico.csv')).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await expect(account).toHaveValue('synthetic-account-1');
  for (const field of [delimiter, decimal, date, sign]) await expect(field).toBeVisible();
  await expect(decimal).toHaveValue('.');
  await expect(date).toHaveValue('iso');
  await preview.press('Enter');
  await expect(page.getByRole('cell', { name: 'Movimiento CSV' })).toBeVisible();
  await expect(confirm).toBeEnabled();
  await sign.selectOption('invert');
  await expect(confirm).toHaveCount(0);

  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.importPreviewCount).toBe(2);
  expect(state.commitCount).toBe(0);
});
