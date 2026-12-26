import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

test.use({ timezoneId: 'UTC' });

test('Movimientos conserva los importes sin atribuirles la divisa de análisis', async ({ request, page }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  expect(reset.ok()).toBe(true);
  const { fixtureTime } = await reset.json() as { fixtureTime: string };
  await page.clock.setFixedTime(new Date(fixtureTime));
  await page.setViewportSize({ width: 320, height: 640 });
  const date = new Date(fixtureTime).toISOString().slice(0, 10);
  const shared = { account: 'synthetic-account-1', date, amount: -2400, displayCurrency: 'GBP', displayAmountMinor: null };
  const writes: string[] = [];
  page.on('request', (entry) => {
    if (new URL(entry.url()).pathname.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method());
  });
  await page.route(/\/api\/v1\/(?:preferences\/currency|reports\/summary)(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const payload = await response.json();
    if (new URL(route.request().url()).pathname.endsWith('/currency')) payload.data.displayCurrency = 'GBP';
    else payload.data.currency = 'GBP';
    await route.fulfill({ response, json: payload });
  });
  await page.route(/\/api\/v1\/transactions\?/, (route) => route.fulfill({ json: {
    data: [
      { ...shared, id: 'unknown', payee_name: 'Origen desconocido', currencyCode: null },
      { ...shared, id: 'unknown-zero', payee_name: 'Cero sin divisa', currencyCode: null, amount: 0 },
      { ...shared, id: 'known', payee_name: 'Euros sin convertir', currencyCode: 'EUR' },
      { ...shared, id: 'converted', payee_name: 'Euros convertidos', currencyCode: 'EUR', displayAmountMinor: -2000 },
    ],
    pagination: { total: 4, limit: 20, offset: 0 },
  } }));
  await page.goto('/movements');
  const row = (name: string) => page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
  const unknown = row('Origen desconocido');
  await expect(unknown).toContainText('-2400 unidades menores (divisa de origen desconocida)');
  await expect(unknown).not.toContainText(/GBP|£|EUR|€|24,00/);
  await expect(row('Cero sin divisa')).toContainText('0 unidades menores (divisa de origen desconocida)');
  await expect(row('Euros sin convertir')).toContainText(/24,00\s*€/u);
  await expect(row('Euros sin convertir')).toContainText('Sin conversión de análisis');
  await expect(row('Euros convertidos')).toContainText(/20,00\s*GBP|£\s*20,00/u);
  await expect(row('Euros convertidos')).not.toContainText('Sin conversión de análisis');

  await unknown.getByRole('button', { name: 'Editar', exact: true }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Revisar cambios' });
  const amount = dialog.getByRole('textbox', { name: 'Importe del registro' });
  await expect(amount).toHaveAccessibleDescription(/Divisa de origen desconocida.*unidades menores/);
  await amount.fill('-25,00');
  await dialog.getByRole('button', { name: 'Previsualizar cambios' }).press('Enter');
  const preview = dialog.getByRole('region', { name: 'Previsualización de cambios' });
  await expect(preview).toContainText('-2400 unidades menores (divisa de origen desconocida)');
  await expect(preview).toContainText('-2500 unidades menores (divisa de origen desconocida)');
  await expect(preview).not.toContainText(/GBP|£|EUR|€|24,00|25,00/);
  await dialog.getByRole('button', { name: 'Cancelar' }).press('Enter');
  await expect(unknown.getByRole('button', { name: 'Editar', exact: true })).toBeFocused();
  expect(writes).toEqual([]);
});


function movementSheet(archive: Buffer): string {
  let offset = 0;
  while (archive.readUInt32LE(offset) === 0x04034b50) {
    const length = archive.readUInt32LE(offset + 18);
    const nameLength = archive.readUInt16LE(offset + 26);
    const start = offset + 30 + nameLength + archive.readUInt16LE(offset + 28);
    if (archive.toString('utf8', offset + 30, offset + 30 + nameLength) === 'xl/worksheets/sheet1.xml') {
      expect(archive.readUInt16LE(offset + 8)).toBe(0);
      return archive.toString('utf8', start, start + length);
    }
    offset = start + length;
  }
  throw new Error('Movement worksheet not found.');
}

for (const [nativeCurrency, currency, locale] of [['JPY', 'KWD', 'es-ES'], ['KWD', 'JPY', 'en-GB']] as const) {
  test('human movement exports use ledger hundredths: ' + nativeCurrency + ' to ' + currency, async ({ request, page }) => {
    const reset = await request.post(fixture + '/__test__/reset');
    expect(reset.ok()).toBe(true);
    const { fixtureTime } = await reset.json() as { fixtureTime: string };
    await page.clock.setFixedTime(new Date(fixtureTime));
    await page.setViewportSize({ width: 320, height: 900 });
    await page.emulateMedia({ colorScheme: locale === 'es-ES' ? 'light' : 'dark', reducedMotion: 'reduce' });
    const date = new Date(fixtureTime).toISOString().slice(0, 10);
    const shared = { account: 'synthetic-account-1', date, displayCurrency: currency };
    const rows = [
      { ...shared, id: 'scale-known', amount: -125000, currencyCode: nativeCurrency, displayAmountMinor: -123450, payee_name: 'Movimiento conocido' },
      { ...shared, id: 'scale-unknown', amount: -100, currencyCode: null, displayAmountMinor: null, payee_name: 'Movimiento sin divisa' },
      { ...shared, id: 'scale-zero', amount: 0, currencyCode: nativeCurrency, displayAmountMinor: 0, payee_name: 'Cero conocido' },
    ];
    const amountText = (minor: number, code: string) => new Intl.NumberFormat(locale, {
      style: 'currency', currency: code, maximumFractionDigits: 2,
    }).format(minor / 100);
    const writes: string[] = [];
    page.on('request', entry => {
      if (new URL(entry.url()).pathname.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method());
    });
    await page.route(/\/api\/v1\/(?:preferences\/app|preferences\/currency|reports\/summary)(?:\?|$)/, async route => {
      const response = await route.fetch();
      const payload = await response.json();
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/app')) payload.data.locale = locale;
      else if (path.endsWith('/currency')) payload.data.displayCurrency = currency;
      else payload.data.currency = currency;
      await route.fulfill({ response, json: payload });
    });
    await page.route(/\/api\/v1\/transactions\?/, route => route.fulfill({ json: {
      data: rows, pagination: { total: rows.length, limit: 200, offset: 0 },
    } }));
    await page.goto('/movements');
    await expect(page.getByRole('row').filter({ has: page.getByText('Movimiento conocido', { exact: true }) }))
      .toContainText(amountText(-123450, currency));
    await page.getByRole('button', { name: 'Preparar exportación' }).press('Enter');
    const preview = page.getByRole('region', { name: 'Previsualización de exportación de movimientos' });
    await expect(preview).toContainText('3 movimientos');

    const [xlsx] = await Promise.all([page.waitForEvent('download'), preview.getByRole('button', { name: 'Descargar Excel (XLSX)' }).press('Enter')]);
    const sheet = movementSheet(await readFile(await xlsx.path()));
    const cell = (address: string) => new RegExp('r="' + address + '"[^>]*><v>([^<]+)</v>', 'u').exec(sheet)?.[1];
    expect([cell('E2'), cell('G2'), cell('H2'), cell('J2')]).toEqual(['-1250', '-125000', '-1234.5', '-123450']);
    expect([cell('E3'), cell('G3'), cell('H3')]).toEqual([undefined, '-100', undefined]);
    expect([cell('E4'), cell('G4'), cell('H4'), cell('J4')]).toEqual(['0', '0', '0', '0']);

    const [pdf] = await Promise.all([page.waitForEvent('popup'), preview.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
    try {
      await expect(pdf.locator('body')).toHaveCSS('font-family', /Arial/u);
      await expect(pdf.locator('table')).toHaveCSS('border-collapse', 'collapse');
      const known = pdf.getByRole('row').filter({ has: pdf.getByText('Movimiento conocido', { exact: true }) });
      await expect(known.getByRole('cell', { name: amountText(-125000, nativeCurrency), exact: true })).toBeVisible();
      await expect(known.getByRole('cell', { name: amountText(-123450, currency), exact: true })).toBeVisible();
      const unknown = pdf.getByRole('row').filter({ has: pdf.getByText('Movimiento sin divisa', { exact: true }) });
      await expect(unknown).toContainText('-100 unidades menores; divisa no disponible');
      await expect(unknown).toContainText('No disponible');
      const zero = pdf.getByRole('row').filter({ has: pdf.getByText('Cero conocido', { exact: true }) });
      await expect(zero.getByRole('cell', { name: amountText(0, nativeCurrency), exact: true })).toBeVisible();
      await expect(zero.getByRole('cell', { name: amountText(0, currency), exact: true })).toBeVisible();
    } finally { await pdf.close(); }

    const [csv] = await Promise.all([page.waitForEvent('download'), preview.getByRole('button', { name: 'Descargar CSV' }).press('Enter')]);
    const csvRows = (await readFile(await csv.path(), 'utf8')).split(/\r?\n/u);
    const rawRow = (description: string) => csvRows.find(row => row.includes(';"' + description + '";'))?.slice(1, -1).split('";"');
    expect(rawRow('Movimiento conocido')?.slice(4, 8)).toEqual(['-125000', nativeCurrency, '-123450', currency]);
    expect(rawRow('Movimiento sin divisa')?.slice(4, 8)).toEqual(['-100', '', '', currency]);
    expect(rawRow('Cero conocido')?.slice(4, 8)).toEqual(['0', nativeCurrency, '0', currency]);
    const [json] = await Promise.all([page.waitForEvent('download'), preview.getByRole('button', { name: 'Descargar JSON' }).press('Enter')]);
    const raw = JSON.parse(await readFile(await json.path(), 'utf8'));
    expect(raw).toMatchObject({ schema: 'personal-budget.transactions-export.v1', recordCount: 3, transactions: [
      { id: 'scale-known', amountMinor: -125000, nativeCurrency, analysisAmountMinor: -123450, analysisCurrency: currency },
      { id: 'scale-unknown', amountMinor: -100, nativeCurrency: null, analysisAmountMinor: null, analysisCurrency: currency },
      { id: 'scale-zero', amountMinor: 0, nativeCurrency, analysisAmountMinor: 0, analysisCurrency: currency },
    ] });
    expect(writes).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}
