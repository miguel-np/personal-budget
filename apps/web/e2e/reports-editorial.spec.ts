import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('report export puts scope first and clears the optional annex on cancel', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/reports');
  await page.getByRole('link', { name: 'Ir a exportar' }).press('Enter');
  const panel = page.getByRole('region', { name: 'Exportación de informes' });
  const prepare = panel.getByRole('button', { name: 'Preparar exportación del informe' });
  await prepare.press('Enter');
  const preview = panel.getByRole('region', { name: 'Previsualización de exportación del informe' });
  await expect(preview.getByRole('heading', { name: /aún no se ha creado ningún archivo/ })).toBeFocused();
  await expect(preview.getByText('Ámbito de cuentas', { exact: true })).toBeVisible();
  const annex = preview.getByRole('checkbox', { name: /Incluir anexo/ });
  await expect(annex).not.toBeChecked();
  await annex.check();
  await preview.getByRole('button', { name: 'Cancelar' }).press('Enter');
  await expect(prepare).toBeFocused();
  await expect(prepare).toHaveAttribute('aria-expanded', 'false');
  await prepare.press('Enter');
  await expect(annex).not.toBeChecked();
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

test('different analysis currencies are shown separately without a misleading difference', async ({ page, request }) => {
  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  const response = await request.get(fixture + '/api/v1/reports/summary?startDate=2026-12-01&endDate=2026-12-31');
  const payload = await response.json();
  await page.route('**/api/v1/reports/summary?*', (route) => {
    const url = new URL(route.request().url());
    const date = url.searchParams.get('startDate');
    return route.fulfill({ json: { data: { ...payload.data, startDate: date, endDate: url.searchParams.get('endDate'), currency: date?.startsWith('2026-11') ? 'GBP' : 'EUR' } } });
  });
  await page.goto('/reports');
  await expect(page.getByText('Los periodos usan divisas distintas. No se calcula la variación.', { exact: true })).toBeVisible();
  const comparison = page.locator('.report-comparison-rows');
  await expect(comparison).toContainText('GBP');
  await expect(comparison.getByText('Diferencia:', { exact: true })).toHaveCount(0);
  await expect(comparison.locator('.signed-amount-bar')).toHaveCount(0);
});

test('a spending change smaller than the displayed precision does not read as zero', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const reportUrl = '/reports?startDate=2026-11-01&endDate=2026-11-30';
  const response = await request.get(fixture + '/api/v1/reports/summary?startDate=2026-11-01&endDate=2026-11-30');
  expect(response.ok()).toBe(true);
  const { data } = await response.json();
  let expense = 10001;
  await page.route('**/api/v1/reports/summary?*', (route) => {
    const dates = new URL(route.request().url()).searchParams;
    const from = dates.get('startDate');
    const amount = from === '2026-11-01' ? expense : 10000;
    return route.fulfill({ json: { data: { ...data, startDate: from, endDate: dates.get('endDate'), currency: 'EUR',
      incomeMinor: 20000, savingsMinor: 20000 - amount, expenseMinor: amount,
      transactionCount: 2, unconvertedTransactionCount: 0 } } });
  });
  for (const [amount, conclusion, difference] of [
    [10001, 'Aumentó menos del 0,1 %', /[+]0,01\s*€/u],
    [9999, 'Disminuyó menos del 0,1 %', /-0,01\s*€/u],
    [10000, 'No cambió', /^0,00\s*€$/u],
    [10100, 'Aumentó un 1 %', /[+]1,00\s*€/u],
  ] as const) {
    expense = amount;
    await page.goto(reportUrl);
    const comparison = page.locator('.report-comparison');
    await expect(comparison.getByText('Gasto frente al periodo anterior: ' + conclusion + '.', { exact: true })).toBeVisible();
    const differenceValue = comparison.locator('.comparison-row').filter({ hasText: 'Gastos' }).locator('dd').last().locator('strong');
    await expect(differenceValue).toHaveText(difference);
    await expect(comparison.locator('.comparison-row').filter({ hasText: 'Gastos' }).locator('.signed-amount-bar')).toHaveCount(2);
  }

  await page.route('**/api/v1/preferences/app', async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    await route.fulfill({ response, json: { ...payload, data: { ...payload.data, locale: 'en-GB' } } });
  });
  const comparison = page.locator('.report-comparison');
  expense = 10001;
  await page.goto(reportUrl);
  await expect(comparison.getByText('Gasto frente al periodo anterior: Aumentó menos del 0.1 %.')).toBeVisible();
  expense = 10020;
  await page.goto(reportUrl);
  await expect(comparison.getByText('Gasto frente al periodo anterior: Aumentó un 0.2 %.')).toBeVisible();
});

function worksheet(archive: Buffer, name: string): string {
  let offset = 0;
  while (archive.readUInt32LE(offset) === 0x04034b50) {
    const length = archive.readUInt32LE(offset + 18);
    const nameLength = archive.readUInt16LE(offset + 26);
    const start = offset + 30 + nameLength + archive.readUInt16LE(offset + 28);
    if (archive.toString('utf8', offset + 30, offset + 30 + nameLength) === name) {
      expect(archive.readUInt16LE(offset + 8)).toBe(0);
      return archive.toString('utf8', start, start + length);
    }
    offset = start + length;
  }
  throw new Error('Worksheet not found: ' + name);
}

test('incomplete coverage suppresses changes in Reports and its exports', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  const response = await request.get(fixture + '/api/v1/reports/summary?startDate=2026-12-01&endDate=2026-12-31');
  const { data } = await response.json();
  await page.route('**/api/v1/reports/summary?*', (route) => {
    const url = new URL(route.request().url());
    const date = url.searchParams.get('startDate');
    const previous = date?.startsWith('2026-11');
    return route.fulfill({ json: { data: {
      ...data, startDate: date, endDate: url.searchParams.get('endDate'), currency: 'EUR',
      expenseMinor: previous ? 10000 : 15000, transactionCount: 2, unconvertedTransactionCount: previous ? 1 : 0,
    } } });
  });
  await page.goto('/reports');
  const comparison = page.locator('.report-comparison');
  await expect.soft(comparison.getByText('Diferencia:', { exact: true })).toHaveCount(0, { timeout: 1_000 });
  await expect.soft(comparison).toContainText('Hay movimientos sin convertir', { timeout: 1_000 });
  const panel = page.getByRole('region', { name: 'Exportación de informes' });
  await panel.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
  const [csv] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar informe CSV' }).press('Enter')]);
  const csvText = await readFile(await csv.path(), 'utf8');
  const expense = csvText.split(/\r?\n/u).find((row) => row.includes(';"Gastos";'));
  expect(expense).toBeDefined();
  expect(expense?.slice(1, -1).split('";"').slice(13, 16)).toEqual(['10000', '', '']);
  expect(csvText).toContain('Importes parciales');
  await expect(panel.getByRole('status').filter({ hasText: 'Hay movimientos sin convertir' })).toBeVisible();

  const [json] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar informe JSON' }).press('Enter')]);
  const exported = JSON.parse(await readFile(await json.path(), 'utf8'));
  expect(exported).toMatchObject({ currenciesComparable: true, comparisonAvailability: 'missing-conversions' });

  const [xlsx] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar libro Excel (XLSX)' }).press('Enter')]);
  const archive = await readFile(await xlsx.path());
  const summarySheet = worksheet(archive, 'xl/worksheets/sheet1.xml');
  expect(summarySheet).toContain('Importes parciales');
  expect(summarySheet).toMatch(/r="B3"[^>]*><v>150<\/v>/u);
  expect(summarySheet).toMatch(/r="D3"[^>]*><v>100<\/v>/u);
  expect(summarySheet).not.toMatch(/r="[FG][35]"[^>]*><v>/u);
  expect(worksheet(archive, 'xl/worksheets/sheet2.xml')).not.toMatch(/r="H2"[^>]*><v>/u);

  const [pdf] = await Promise.all([page.waitForEvent('popup'), panel.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
  await expect(pdf.getByText('Hay movimientos sin convertir', { exact: false }).first()).toBeVisible();
  await expect(pdf.locator('body')).toHaveCSS('font-family', /Arial/u);
  await expect(pdf.locator('table').first()).toHaveCSS('border-collapse', 'collapse');
  const expenseRow = pdf.getByRole('row').filter({ has: pdf.getByRole('rowheader', { name: 'Gastos', exact: true }) });
  await expect(expenseRow.getByRole('cell')).toHaveText([/150/, /100/, 'Variación omitida']);
  const rateRow = pdf.getByRole('row').filter({ has: pdf.getByRole('rowheader', { name: 'Tasa de ahorro', exact: true }) });
  await expect(rateRow).toContainText('Variación omitida');
});

for (const observed of [false, true]) {
  test('zero spending is shown only when supported by recorded activity: ' + observed, async ({ page, request }) => {
    await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
    const response = await request.get(fixture + '/api/v1/reports/summary?startDate=2026-12-01&endDate=2026-12-31');
    const { data } = await response.json();
    await page.route('**/api/v1/reports/summary?*', (route) => {
      const url = new URL(route.request().url());
      const date = url.searchParams.get('startDate');
      const previous = date?.startsWith('2026-11');
      return route.fulfill({ json: { data: { ...data,
        startDate: date, endDate: url.searchParams.get('endDate'), currency: 'EUR',
        incomeMinor: previous && !observed ? 0 : 50000, expenseMinor: previous ? 0 : 15000,
        transactionCount: previous && !observed ? 0 : 2, unconvertedTransactionCount: 0,
      } } });
    });
    await page.goto('/reports');
    const comparison = page.locator('.report-comparison');
    const expense = comparison.locator('.comparison-row').filter({ hasText: 'Gastos' });
    if (observed) {
      await expect(expense).toContainText('0,00');
      await expect(expense.getByText('Diferencia:', { exact: true })).toBeVisible();
      await expect(comparison).toContainText('no hay un porcentaje de variación comparable');
    } else {
      await expect(expense).toContainText('No disponible');
      await expect(expense.getByText('Diferencia:', { exact: true })).toHaveCount(0);
      await expect(comparison).toContainText('la ausencia de datos no equivale a cero');
    }
  });
}

test('report identifies an open calendar interval without changing selected dates', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  const periods: Array<[string | null, string | null]> = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/reports/summary') {
      periods.push([url.searchParams.get('startDate'), url.searchParams.get('endDate')]);
    }
  });
  await page.goto('/reports');
  const reports = page.getByRole('region', { name: 'Informes del periodo' });
  await expect(reports.getByRole('heading', { name: 'Periodo actual y anterior' })).toBeVisible();
  expect(periods).toEqual(expect.arrayContaining([['2026-12-01', '2026-12-31'], ['2026-11-01', '2026-11-30']]));
  const note = /no ajusta la comparación por los días transcurridos/;
  await expect(reports.getByText(note)).toBeVisible();

  const exportPanel = page.getByRole('region', { name: 'Exportación de informes' });
  await exportPanel.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
  const preview = exportPanel.getByRole('region', { name: 'Previsualización de exportación del informe' });
  await expect(preview.getByRole('heading', { name: /aún no se ha creado ningún archivo/ })).toBeFocused();
  await expect(preview.getByText(note).filter({ visible: true })).toBeVisible();
  const [csv] = await Promise.all([page.waitForEvent('download'), preview.getByRole('button', { name: 'Descargar informe CSV' }).press('Enter')]);
  expect(await readFile(await csv.path(), 'utf8')).toMatch(note);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.goto('/reports?startDate=2026-11-01&endDate=2026-11-30');
  await expect(reports.getByRole('heading', { name: 'Periodo actual y anterior' })).toBeVisible();
  await expect(reports.getByText(note)).toHaveCount(0);
  await exportPanel.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
  await expect(preview.getByText(note)).toHaveCount(0);
});

test('opening a finding in Reports preserves its dates across browser history and reload', async ({ context, page, request }) => {
  const instant = new Date('2026-12-14T12:00:00Z');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.setFixedTime(instant);
  const scope = await request.put(fixture + '/api/v1/preferences/accounts', {
    data: { mode: 'selected', accountIds: ['synthetic-account-1'] },
  });
  expect(scope.ok()).toBe(true);
  await page.route('**/api/v1/reviews/periodic', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    const review = payload.data;
    Object.assign(review.findings[0], {
      type: 'expense-change', navigationTarget: '/reports',
      metrics: { previousStartDate: '2026-03-31', previousEndDate: '2026-04-30' },
    });
    review.run.items[0].findingType = 'expense-change';
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/reports');
  await expect(page).toHaveURL(/\/reports$/u);
  const reportContext = page.locator('.report-context');
  await expect(reportContext).toContainText('1 dic 2026 a 31 dic 2026');

  await page.goto('/reports?startDate=2026-04-01&endDate=2026-04-30');
  await expect(reportContext).toContainText('1 abr 2026 a 30 abr 2026');
  await page.getByRole('link', { name: 'Revisión financiera', exact: true }).click();
  await page.getByLabel('Fecha de referencia de la revisión').fill('2026-05-18');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Abrir detalle' }).press('Enter');
  await expect(page).toHaveURL(/\/reports\?startDate=2026-05-01&endDate=2026-05-31$/u);
  const dateLabels = ['1 may 2026 a 31 may 2026', '31 mar 2026 a 30 abr 2026'];
  const expectedScope = 'Cuentas seleccionadas: Cuenta sintética · EUR';
  await expect(reportContext.locator('dd')).toHaveText([...dateLabels, expectedScope]);

  await page.goBack();
  await expect(page).toHaveURL(/\/review$/u);
  await page.goBack();
  await expect(page).toHaveURL(/\/reports\?startDate=2026-04-01&endDate=2026-04-30$/u);
  await expect(reportContext.locator('dd').first()).toHaveText('1 abr 2026 a 30 abr 2026');
  await page.goForward();
  await expect(page).toHaveURL(/\/review$/u);
  await page.goForward();
  await expect(reportContext.locator('dd')).toHaveText([...dateLabels, expectedScope]);

  await page.reload();
  await expect(reportContext.locator('dd')).toHaveText([...dateLabels, expectedScope]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  // The URL restores dates, not the accounts active when it was made.
  const newScope = await request.put(fixture + '/api/v1/preferences/accounts', {
    data: { mode: 'all', accountIds: [] },
  });
  expect(newScope.ok()).toBe(true);
  const reopened = await context.newPage();
  await reopened.goto(page.url());
  await expect(reopened.locator('.report-context dd')).toHaveText([...dateLabels, 'Todas las cuentas abiertas (3) · EUR']);
  await reopened.close();
});

test('different account sets block amount and count deltas in Reports and exports', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  const response = await request.get(fixture + '/api/v1/reports/summary?startDate=2026-12-01&endDate=2026-12-31');
  const { data } = await response.json();
  await page.route('**/api/v1/reports/summary?*', (route) => {
    const url = new URL(route.request().url());
    const date = url.searchParams.get('startDate');
    const previous = date?.startsWith('2026-11');
    return route.fulfill({ json: { data: {
      ...data, startDate: date, endDate: url.searchParams.get('endDate'), currency: 'EUR',
      accountScope: { mode: 'selected', label: 'Una cuenta', accountNames: ['Cuenta sintética'],
        accountIds: [previous ? 'previous-synthetic-id' : 'current-synthetic-id'] },
      expenseMinor: previous ? 30000 : 10000, transactionCount: previous ? 7 : 3, unconvertedTransactionCount: 0,
    } } });
  });
  await page.goto('/reports');
  const comparison = page.locator('.report-comparison');
  await expect(comparison).toContainText('Los periodos usan cuentas distintas. No se calcula la variación.');
  await expect(comparison).toContainText(/100,00\s*€/u);
  await expect(comparison).toContainText(/300,00\s*€/u);
  await expect(comparison.getByText('Diferencia:', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Cuentas del periodo actual', { exact: true })).toBeVisible();

  const panel = page.getByRole('region', { name: 'Exportación de informes' });
  await panel.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
  const [csv] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar informe CSV' }).press('Enter')]);
  const csvText = await readFile(await csv.path(), 'utf8');
  for (const [label, expected] of [['Gastos', '30000'], ['Movimientos del periodo', '7']]) {
    const row = csvText.split(/\r?\n/u).find(line => line.includes(';"' + label + '";'));
    expect(row?.slice(1, -1).split('";"').slice(13, 16)).toEqual([expected, '', '']);
  }
  expect(csvText).toContain('Periodo actual: Una cuenta');

  const [json] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar informe JSON' }).press('Enter')]);
  const jsonText = await readFile(await json.path(), 'utf8');
  expect(JSON.parse(jsonText)).toMatchObject({ currenciesComparable: true, comparisonAvailability: 'different-accounts' });
  expect(jsonText).not.toContain('synthetic-id');

  const [xlsx] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar libro Excel (XLSX)' }).press('Enter')]);
  const summary = worksheet(await readFile(await xlsx.path()), 'xl/worksheets/sheet1.xml');
  expect(summary).toContain('Los periodos usan cuentas distintas');
  expect(summary).not.toMatch(/r="[FG][38]"[^>]*><v>/u);

  const [pdf] = await Promise.all([page.waitForEvent('popup'), panel.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
  await expect(pdf.getByText('Los periodos usan cuentas distintas. No se calcula la variación.', { exact: true })).toBeVisible();
  const count = pdf.getByRole('row').filter({ has: pdf.getByRole('rowheader', { name: 'Movimientos del periodo', exact: true }) });
  await expect(count.getByRole('cell')).toHaveText(['3', '7', 'Variación omitida']);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

for (const [label, currentCount, currentExcluded, currentMinor, previousCount, previousExcluded, previousMinor] of [
  ['no activity now, real zero before', 0, 0, 0, 2, 0, 0],
  ['real zero now, no activity before', 2, 0, 0, 0, 0, 0],
  ['all unconverted now, partial before', 2, 2, 0, 2, 1, 15000],
  ['partial now, all unconverted before', 2, 1, 15000, 2, 2, 0],
] as const) {
  test('human report exports distinguish missing amounts: ' + label, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
    await page.route('**/api/v1/reports/summary?*', async route => {
      const previous = new URL(route.request().url()).searchParams.get('startDate')?.startsWith('2026-11');
      const response = await route.fetch();
      const payload = await response.json();
      Object.assign(payload.data, {
        expenseMinor: previous ? previousMinor : currentMinor,
        transactionCount: previous ? previousCount : currentCount,
        unconvertedTransactionCount: previous ? previousExcluded : currentExcluded,
      });
      await route.fulfill({ response, json: payload });
    });
    const currentKnown = currentCount > currentExcluded;
    const previousKnown = previousCount > previousExcluded;
    await page.goto('/reports');
    const panel = page.getByRole('region', { name: 'Exportación de informes' });
    await panel.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
    const [csv] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar informe CSV' }).press('Enter')]);
    const csvText = await readFile(await csv.path(), 'utf8');
    const csvRow = csvText.split(/\r?\n/u).find(row => row.includes(';"Gastos";'))?.slice(1, -1).split('";"');
    expect(csvRow?.[9]).toBe(currentKnown ? String(currentMinor) : '');
    expect(csvRow?.slice(13, 16)).toEqual([previousKnown ? String(previousMinor) : '', '', '']);
    const [xlsx] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar libro Excel (XLSX)' }).press('Enter')]);
    const sheet = worksheet(await readFile(await xlsx.path()), 'xl/worksheets/sheet1.xml');
    for (const [cell, known, minor] of [['B3', currentKnown, currentMinor], ['D3', previousKnown, previousMinor]] as const) {
      const numeric = new RegExp('r="' + cell + '"[^>]*><v>([^<]+)</v>', 'u').exec(sheet)?.[1];
      expect(numeric).toBe(known ? String(minor / 100) : undefined);
    }
    const [pdf] = await Promise.all([page.waitForEvent('popup'), panel.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
    const printExpense = pdf.getByRole('row').filter({ has: pdf.getByRole('rowheader', { name: 'Gastos', exact: true }) });
    await expect(printExpense.getByRole('cell')).toHaveText([
      currentKnown ? new RegExp('^' + currentMinor / 100 + ',00\\s*€$', 'u') : 'No disponible',
      previousKnown ? new RegExp('^' + previousMinor / 100 + ',00\\s*€$', 'u') : 'No disponible',
      'Variación omitida',
    ]);
    await pdf.close();
    if (currentExcluded === 1 || previousExcluded === 1) expect(csvText).toContain('Importes parciales');
    const [json] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar informe JSON' }).press('Enter')]);
    const raw = JSON.parse(await readFile(await json.path(), 'utf8'));
    expect(raw).toMatchObject({ schema: 'personal-budget.report-export.v1',
      current: { metrics: { expenseMinor: currentMinor } }, comparison: { metrics: { expenseMinor: previousMinor } },
    });
  });
}

test('report category rows reveal exact counts without replacing the data table', async ({ page, request }) => {
  const start = '2026-11-01';
  const end = '2026-11-30';
  const response = await request.get(fixture + '/api/v1/reports/summary?startDate=' + start + '&endDate=' + end);
  expect(response.ok()).toBe(true);
  const { data } = await response.json();
  await page.route('**/api/v1/reports/summary?*', (route) => {
    const dates = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: { data: { ...data, startDate: dates.get('startDate'), endDate: dates.get('endDate'),
      expensesByCategory: [
        { categoryId: 'food', categoryName: 'Compra del hogar', transactionCount: 3, amountMinor: 12550 },
        { categoryId: 'refunds', categoryName: 'Devoluciones', transactionCount: 1, amountMinor: 0 },
      ] } } });
  });
  await page.goto('/reports?startDate=' + start + '&endDate=' + end);
  const chart = page.locator('.report-distribution');
  const food = chart.locator('.report-category-detail summary').filter({ hasText: 'Compra del hogar' });
  const refunds = chart.locator('.report-category-detail summary').filter({ hasText: 'Devoluciones' });
  await expect(food).toContainText(/125,50\s*€/u);
  const count = chart.getByText('3 movimientos', { exact: true });
  await expect(count).toBeHidden();
  await food.press('Enter');
  await expect(food).toBeFocused();
  expect(await food.evaluate((element) => getComputedStyle(element).display)).toBe('list-item');
  await expect(count).toBeVisible();
  await food.press('Space');
  await expect(count).toBeHidden();
  await expect(chart.locator('.category-bar-row').filter({ hasText: 'Devoluciones' }).locator('.bar-track span')).toHaveCSS('width', '0px');
  for (const [width, theme] of [[320, 'dark'], [768, 'light'], [1280, 'dark']] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await refunds.click();
    await expect(chart.getByText('1 movimiento', { exact: true })).toBeVisible();
    await refunds.click();
    expect((await refunds.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await chart.getByText('Ver datos en tabla', { exact: true }).press('Enter');
  await expect(chart.getByRole('row', { name: /Compra del hogar.*125,50.*3/u })).toBeVisible();
});

for (const locale of ['es-ES', 'en-GB'] as const) {
  test('printed report names each table and uses the selected percentage notation: ' + locale, async ({ page }) => {
    await page.route('**/api/v1/preferences/app', async (route) => {
      const response = await route.fetch();
      const payload = await response.json();
      await route.fulfill({ response, json: { ...payload, data: { ...payload.data, locale } } });
    });
    await page.route('**/api/v1/reports/summary?*', async (route) => {
      const response = await route.fetch();
      const payload = await response.json();
      const current = new URL(route.request().url()).searchParams.get('startDate') === '2026-11-01';
      await route.fulfill({ response, json: { ...payload, data: {
        ...payload.data, currency: 'EUR', transactionCount: 2, unconvertedTransactionCount: 0,
        savingsRatePercent: current ? 12.5 : 10.25,
      } } });
    });
    await page.route('**/api/v1/transactions?*', (route) => route.fulfill({ json: {
      data: [{
        id: 'print-fixture', date: '2026-11-15', account: 'synthetic-account-1', amount: -12550,
        currencyCode: 'EUR', displayAmountMinor: -12550, displayCurrency: 'EUR', imported_payee: 'Movimiento de ejemplo',
      }],
      pagination: { total: 1, limit: 200, offset: 0 },
    } }));
    await page.goto('/reports?startDate=2026-11-01&endDate=2026-11-30');
    await page.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
    const panel = page.getByRole('region', { name: 'Previsualización de exportación del informe' });
    await panel.getByRole('checkbox', { name: /Incluir anexo/ }).check();
    const [pdf] = await Promise.all([page.waitForEvent('popup'), panel.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
    try {
      await expect(pdf.locator('html')).toHaveAttribute('lang', 'es');
      await expect(pdf.getByRole('table')).toHaveCount(4);
      const summary = pdf.getByRole('table', { name: 'Resumen comparativo' });
      const rate = summary.getByRole('row').filter({ has: pdf.getByRole('rowheader', { name: 'Tasa de ahorro' }) });
      await expect(rate.getByRole('cell')).toHaveText(locale === 'es-ES'
        ? ['12,5 %', '10,25 %', '2,25 puntos porcentuales']
        : ['12.5 %', '10.25 %', '2.25 puntos porcentuales']);
      for (const [heading, column] of [
        ['Resumen comparativo', 'Métrica'],
        ['Gastos por categoría', 'Categoría'],
        ['Ingresos por categoría', 'Categoría'],
        ['Anexo de movimientos del periodo actual', 'Fecha'],
      ] as const) {
        const table = pdf.getByRole('table', { name: heading, exact: true });
        const headingId = await pdf.getByRole('heading', { name: heading, exact: true, level: 2 }).getAttribute('id');
        expect(headingId).toBeTruthy();
        await expect(table).toHaveAttribute('aria-labelledby', headingId!);
        await expect(table.getByRole('columnheader', { name: column, exact: true })).toHaveAttribute('scope', 'col');
      }
      await expect(rate.getByRole('rowheader')).toHaveAttribute('scope', 'row');
      const annex = pdf.getByRole('table', { name: 'Anexo de movimientos del periodo actual' });
      await expect(annex.getByRole('rowheader', { name: 'Movimiento de ejemplo' })).toHaveAttribute('scope', 'row');
      const printedAmount = locale === 'es-ES' ? /-125,50\s*€/u : /-€125\.50/u;
      await expect(annex.getByRole('cell', { name: printedAmount })).toHaveCount(2);
    } finally { await pdf.close(); }
  });
}


for (const [currency, locale] of [['JPY', 'es-ES'], ['KWD', 'en-GB']] as const) {
  test('human report exports match ledger hundredths in ' + currency, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.emulateMedia({ colorScheme: currency === 'JPY' ? 'light' : 'dark', reducedMotion: 'reduce' });
    const nativeCurrency = currency === 'JPY' ? 'KWD' : 'JPY';
    const currentMinor = 125000;
    const previousMinor = 100000;
    const amountText = (minor: number, code: string) => new Intl.NumberFormat(locale, {
      style: 'currency', currency: code, maximumFractionDigits: 2,
    }).format(minor / 100);
    await page.route('**/api/v1/preferences/app', async route => {
      const response = await route.fetch();
      const payload = await response.json();
      await route.fulfill({ response, json: { ...payload, data: { ...payload.data, locale } } });
    });
    await page.route('**/api/v1/reports/summary?*', async route => {
      const response = await route.fetch();
      const payload = await response.json();
      const current = new URL(route.request().url()).searchParams.get('startDate') === '2026-11-01';
      const expenseMinor = current ? currentMinor : previousMinor;
      await route.fulfill({ response, json: { ...payload, data: { ...payload.data,
        currency, transactionCount: 2, unconvertedTransactionCount: 0, incomeMinor: 0, expenseMinor,
        savingsMinor: -expenseMinor, savingsRatePercent: null,
        expensesByCategory: [{ categoryId: 'ledger-category', categoryName: 'Gasto de ejemplo', amountMinor: expenseMinor, transactionCount: 2 }],
        incomeByCategory: [{ categoryId: 'ledger-zero', categoryName: 'Cero registrado', amountMinor: 0, transactionCount: 1 }],
      } } });
    });
    await page.route('**/api/v1/transactions?*', route => route.fulfill({ json: {
      data: [
        { id: 'scale-known', date: '2026-11-15', account: 'synthetic-account-1', amount: -123450,
          currencyCode: nativeCurrency, displayAmountMinor: -currentMinor, displayCurrency: currency, imported_payee: 'Movimiento conocido' },
        { id: 'scale-unknown', date: '2026-11-16', account: 'synthetic-account-1', amount: -100,
          currencyCode: null, displayAmountMinor: null, displayCurrency: currency, imported_payee: 'Movimiento sin divisa' },
      ], pagination: { total: 2, limit: 200, offset: 0 },
    } }));
    await page.goto('/reports?startDate=2026-11-01&endDate=2026-11-30');
    const onScreen = page.locator('.report-comparison-rows .comparison-row').filter({ has: page.getByText('Gastos', { exact: true }) });
    await expect(onScreen).toContainText(amountText(currentMinor, currency));
    await page.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
    const panel = page.getByRole('region', { name: 'Previsualización de exportación del informe' });
    await panel.getByText('Contenido, conversiones y avisos', { exact: true }).press('Enter');
    await expect(panel.getByText(/CSV y JSON conservan los enteros originales \(dos decimales implícitos en cualquier divisa\)\. Excel y la vista imprimible muestran los importes como en pantalla\./u)).toBeVisible();
    await expect(panel.getByText(/según la precisión de cada divisa/u)).toHaveCount(0);
    await panel.getByRole('checkbox', { name: /Incluir anexo/ }).check();
    const [xlsx] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar libro Excel (XLSX)' }).press('Enter')]);
    const archive = await readFile(await xlsx.path());
    const cell = (sheet: number, address: string) =>
      new RegExp('r="' + address + '"[^>]*><v>([^<]+)</v>', 'u').exec(worksheet(archive, 'xl/worksheets/sheet' + sheet + '.xml'))?.[1];
    expect([cell(1, 'B3'), cell(1, 'D3'), cell(1, 'F3')]).toEqual(['1250', '1000', '250']);
    expect([cell(2, 'B2'), cell(2, 'E2'), cell(2, 'H2'), cell(3, 'B2')]).toEqual(['1250', '1000', '250', '0']);
    expect([cell(4, 'E2'), cell(4, 'G2'), cell(4, 'H2'), cell(4, 'J2')]).toEqual(['-1234.5', '-123450', '-1250', '-125000']);
    expect([cell(4, 'E3'), cell(4, 'G3'), cell(4, 'H3')]).toEqual([undefined, '-100', undefined]);

    const [pdf] = await Promise.all([page.waitForEvent('popup'), panel.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
    try {
      const summary = pdf.getByRole('table', { name: 'Resumen comparativo' });
      await expect(summary.getByRole('row').filter({ has: pdf.getByRole('rowheader', { name: 'Gastos', exact: true }) }).getByRole('cell'))
        .toHaveText([amountText(currentMinor, currency), amountText(previousMinor, currency), amountText(currentMinor - previousMinor, currency)]);
      const expenses = pdf.getByRole('table', { name: 'Gastos por categoría' });
      await expect(expenses.getByRole('row').filter({ has: pdf.getByRole('rowheader', { name: 'Gasto de ejemplo' }) }).getByRole('cell'))
        .toHaveText([amountText(currentMinor, currency), amountText(previousMinor, currency), amountText(currentMinor - previousMinor, currency)]);
      const annex = pdf.getByRole('table', { name: 'Anexo de movimientos del periodo actual' });
      const known = annex.getByRole('row').filter({ has: pdf.getByRole('rowheader', { name: 'Movimiento conocido' }) });
      await expect(known.getByRole('cell', { name: amountText(-123450, nativeCurrency), exact: true })).toBeVisible();
      await expect(known.getByRole('cell', { name: amountText(-currentMinor, currency), exact: true })).toBeVisible();
      const unknown = annex.getByRole('row').filter({ has: pdf.getByRole('rowheader', { name: 'Movimiento sin divisa' }) });
      await expect(unknown).toContainText('-100 unidades menores; divisa desconocida');
      await expect(unknown).toContainText('No disponible');
    } finally { await pdf.close(); }

    const [csv] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar informe CSV' }).press('Enter')]);
    const csvRow = (await readFile(await csv.path(), 'utf8')).split(/\r?\n/u).find(row => row.includes(';"Gastos";'))?.slice(1, -1).split('";"');
    expect(csvRow?.[9]).toBe(String(currentMinor));
    expect(csvRow?.slice(13, 15)).toEqual([String(previousMinor), String(currentMinor - previousMinor)]);
    const [json] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Descargar informe JSON' }).press('Enter')]);
    const raw = JSON.parse(await readFile(await json.path(), 'utf8'));
    expect(raw).toMatchObject({ schema: 'personal-budget.report-export.v1',
      current: { metrics: { expenseMinor: currentMinor } }, comparison: { metrics: { expenseMinor: previousMinor } },
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}
