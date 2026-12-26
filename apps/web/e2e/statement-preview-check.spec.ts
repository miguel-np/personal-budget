import { expect, test } from '@playwright/test';
import { syntheticOfx } from './fixtures/synthetic-ofx.js';

const fixtureApi = 'http://127.0.0.1:3000';

function balancedOfx(): Buffer {
  const rows = Array.from({ length: 51 }, (_, index) => {
    const date = index === 50 ? '20261013' : '20261012';
    const amount = index === 50 ? '0.50' : '-0.01';
    return `<STMTTRN><DTPOSTED>${date}<TRNAMT>${amount}<FITID>synthetic-${index}<NAME>Fila sintética ${index + 1}</STMTTRN>`;
  });
  return Buffer.from(syntheticOfx().toString().replace(/<BANKTRANLIST>[\s\S]*?<\/BANKTRANLIST>/,
    '<BANKTRANLIST>\n' + rows.join('\n') + '\n</BANKTRANLIST>'), 'latin1');
}

test('OFX preview checks all prepared rows on mobile without writing transactions', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  await page.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({
    name: 'extracto-sintetico.ofx', mimeType: 'application/x-ofx', buffer: balancedOfx(),
  });
  await page.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  const check = page.getByRole('region', { name: 'Comprobación del extracto' });
  await expect(check).toContainText('Neto de las filas');
  await expect(check).toContainText('12 oct 2026 a 13 oct 2026');
  await expect(check).toContainText('también las que coincidan con movimientos registrados');
  await expect(check.getByText('0,50 €', { exact: true })).toHaveCount(2);
  await expect(check.getByText('0,00 €', { exact: true })).toBeVisible();
  await expect(page.getByText(/primeras 50 filas de 51/)).toBeVisible();
  const fits = await check.evaluate((element) => element.scrollWidth <= element.clientWidth);
  expect(fits).toBe(true);
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.lastImportPreview.records).toHaveLength(51);
  expect(state.commitCount).toBe(0);
});


test('CSV preview shows the captured period without assuming the account currency', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).click();
  await page.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({
    name: 'extracto-sintetico.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Fecha;Concepto;Importe\n2026-10-12;Cargo sintético;-0,50\n2026-10-13;Abono sintético;0,50\n'),
  });
  await page.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.getByLabel('Formato de fecha').selectOption('iso');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  const check = page.getByRole('region', { name: 'Comprobación del extracto' });
  await expect(check).toContainText('12 oct 2026 a 13 oct 2026');
  await expect(check).toContainText('sin una única divisa verificable');
  await expect(check.getByText('Neto de las filas')).toHaveCount(0);
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).commitCount).toBe(0);
});
