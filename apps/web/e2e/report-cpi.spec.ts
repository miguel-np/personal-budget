import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('CPI requires separate consent and mapping for each official series', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
  const requests: unknown[] = [];
  await page.route('**/api/v1/categories', (route) => route.fulfill({ json: { data: [
    { id: 'food', name: 'Supermercado sintético', isIncome: false },
    { id: 'electricity', name: 'Luz sintética', isIncome: false },
    { id: 'gas', name: 'Gas sintético', isIncome: false },
    { id: 'water', name: 'Agua sintética', isIncome: false },
    { id: 'salary', name: 'Nómina sintética', isIncome: true },
  ] } }));
  await page.route('**/api/v1/reports/category-cpi', (route) => {
    const request = route.request().postDataJSON();
    requests.push(request);
    const electricity = request.topic === 'electricity';
    const seriesByTopic = new Map([
      ['electricity', { table: '76127', category: 'Luz sintética', seriesCode: 'IPC291023' }],
      ['natural-gas', { table: '79184', category: 'Gas sintético', seriesCode: 'IPC291843' }],
      ['water-supply', { table: '79184', category: 'Agua sintética', seriesCode: 'IPC291827' }],
    ]);
    const { table, category, seriesCode } = seriesByTopic.get(request.topic) ??
      { table: '76125', category: 'Supermercado sintético', seriesCode: 'IPC290755' };
    return route.fulfill({ json: { data: {
      ...(request.comparison === 'twelve-months' ? { comparison: 'twelve-months', ...(electricity ? {} : { previousStartMonth: '2024-12', currentStartMonth: '2025-12' }) } : {}),
      status: 'ready', category, month: '2026-11', previousMonth: '2025-11',
      previousExpenseMinor: 10_000, currentExpenseMinor: 12_000, scopeLabel: 'Cuentas incluidas', previousIndex: 100, currentIndex: 110,
      nominalPercent: 20, indexPercent: 10, adjustedPercent: 9.0909, downloadedAt: '2026-12-12', checkedAt: '2026-12-14',
      request: { officialDataUrl: 'https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/' + seriesCode + '?nult=36', lastObservations: 36 },
      series: { ...(request.topic === 'water-supply' ? { dimensions: { group: '04411', classification: 'ECOICOP v2' } } : {}), agency: 'INE', seriesCode, indexBase: 2025, table, attribution: 'Fuente: INE.',
        officialTableUrl: 'https://www.ine.es/jaxiT3/Tabla.htm?t=' + table,
        methodologyUrl: 'https://www.ine.es/metodologia/t25/metodologia_IPC_base_2025.pdf',
        reuseTermsUrl: 'https://www.ine.es/aviso_legal/' },
    } } });
  });
  await page.goto('/reports');
  const disclosure = page.getByText('Comparar gasto con el IPC', { exact: true });
  await disclosure.press('Enter');
  const category = page.getByRole('combobox', { name: 'Categoría de gasto', exact: true });
  const button = page.getByRole('button', { name: 'Consultar IPC y comparar' });
  await expect(button).toBeDisabled();
  await expect(category).not.toContainText('Nómina sintética');
  await category.selectOption('food');
  expect(requests).toHaveLength(0);
  const preview = page.locator('#report-cpi-period-preview');
  const month = page.getByLabel('Mes cerrado');
  await month.fill('2024-02');
  await expect(preview).toContainText('1 feb 2024 a 29 feb 2024');
  await expect(preview).toContainText('1 feb 2023 a 28 feb 2023');
  await month.fill('2026-12');
  await expect(preview).toHaveCount(0);
  await month.fill('2026-11');
  expect(requests).toHaveLength(0);
  await page.getByRole('checkbox', { name: /autorizo esta consulta al INE/ }).check();
  await button.press('Enter');
  await expect(page.getByRole('heading', { name: 'Supermercado sintético: noviembre de 2026 frente a noviembre de 2025' })).toBeVisible();
  expect(requests).toEqual([{ categoryId: 'food', month: '2026-11', confirmed: true }]);
  await expect(button).toBeDisabled();
  await expect(page.getByText('Gasto neto registrado', { exact: true })).toBeVisible();
  await expect(page.getByText('Variación aproximada ajustada por IPC')).toBeVisible();
  await expect(page.getByText('+9,09 %')).toBeVisible();
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await page.getByRole('combobox', { name: 'Comparación', exact: true }).selectOption('twelve-months');
  const annualMonth = page.getByLabel('Último mes del periodo reciente');
  await annualMonth.fill('2026-01');
  await expect(preview).toContainText('1 feb 2025 a 31 ene 2026');
  await expect(preview).toContainText('1 feb 2024 a 31 ene 2025');
  await annualMonth.fill('2026-06');
  await expect(preview).toContainText('1 jul 2025 a 30 jun 2026');
  await expect(preview).toContainText('1 jul 2024 a 30 jun 2025');
  await annualMonth.fill('2026-11');
  expect(requests).toHaveLength(1);
  await expect(button).toBeDisabled();
  await page.getByRole('checkbox', { name: /autorizo esta consulta al INE/ }).check();
  await button.press('Enter');
  await expect(page.getByRole('heading', { name: 'Supermercado sintético: diciembre de 2025 a noviembre de 2026 frente a diciembre de 2024 a noviembre de 2025' })).toBeVisible();
  expect(requests[1]).toEqual({ categoryId: 'food', month: '2026-11', confirmed: true, comparison: 'twelve-months' });
  await page.getByLabel('Último mes del periodo reciente').fill('2026-10');
  await expect(page.getByRole('heading', { name: 'Supermercado sintético: diciembre de 2025 a noviembre de 2026 frente a diciembre de 2024 a noviembre de 2025' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Supermercado sintético: noviembre de 2026 frente a noviembre de 2025' })).toHaveCount(0);
  await expect(button).toBeDisabled();
  const consent = page.getByRole('checkbox', { name: /autorizo esta consulta al INE/ });
  await consent.check();
  const topic = page.getByRole('combobox', { name: 'Índice oficial' });
  await topic.selectOption('electricity');
  await expect(category).toHaveValue('');
  await expect(consent).not.toBeChecked();
  await expect(button).toBeDisabled();
  await expect(page.getByText('No mezcles gas, agua', { exact: false })).toBeVisible();
  expect(requests).toHaveLength(2);
  await category.selectOption('electricity');
  await expect(preview).toContainText('1 nov 2025 a 31 oct 2026');
  await expect(preview).toContainText('1 nov 2024 a 31 oct 2025');
  expect(requests).toHaveLength(2);
  await consent.check();
  await button.press('Enter');
  await expect(page.getByText('No se recibieron límites válidos para ambos periodos.')).toBeVisible();
  await expect(page.getByText('Variación aproximada ajustada por IPC')).toHaveCount(0);
  await expect(page.getByText('IPC oficial de electricidad', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Gasto neto registrado', { exact: true })).toHaveCount(0);
  await expect(page.getByText('+9,09 %', { exact: true })).toHaveCount(0);
  expect(requests[2]).toEqual({
    categoryId: 'electricity', topic: 'electricity', month: '2026-10', confirmed: true, comparison: 'twelve-months',
  });
  await page.getByRole('combobox', { name: 'Comparación', exact: true }).selectOption('month');
  await page.getByLabel('Mes cerrado').fill('2026-11');
  await consent.check();
  await button.press('Enter');
  await expect(page.getByRole('heading', { name: 'Luz sintética: noviembre de 2026 frente a noviembre de 2025' })).toBeVisible();
  await expect(page.getByText('IPC oficial de electricidad', { exact: true })).toBeVisible();
  await expect(page.getByText('no tu tarifa ni el consumo', { exact: false })).toBeVisible();
  await consent.check();
  await topic.selectOption('natural-gas');
  await expect(page.getByText('IPC oficial de electricidad', { exact: true })).toHaveCount(0);
  await expect(category).toHaveValue('');
  await expect(consent).not.toBeChecked();
  await expect(button).toBeDisabled();
  await expect(page.locator('#report-cpi-category-help')).toContainText('No mezcles facturas de luz y gas, butano, propano');
  await category.selectOption('gas');
  expect(requests).toHaveLength(4);
  await consent.check();
  await button.press('Enter');
  await expect(page.getByRole('heading', { name: 'Gas sintético: noviembre de 2026 frente a noviembre de 2025' })).toBeVisible();
  await expect(page.getByText('IPC oficial de gas natural', { exact: true })).toBeVisible();
  await expect(page.getByText('no tu tarifa, tu consumo ni lo que debería costar tu factura', { exact: false })).toBeVisible();
  expect(requests[4]).toEqual({ categoryId: 'gas', topic: 'natural-gas', month: '2026-11', confirmed: true });
  await consent.check();
  await topic.selectOption('water-supply');
  await expect(page.getByText('IPC oficial de gas natural', { exact: true })).toHaveCount(0);
  await expect(category).toHaveValue('');
  await expect(category).toHaveAccessibleDescription(/saneamiento, alcantarillado, agua embotellada/u);
  await expect(consent).not.toBeChecked();
  await category.selectOption('water');
  await expect(preview).toContainText('1 nov 2026 a 30 nov 2026');
  await expect(preview).toContainText('1 nov 2025 a 30 nov 2025');
  await expect(button).toBeDisabled();
  expect(requests).toHaveLength(5);
  await consent.press('Space');
  await button.press('Enter');
  await expect(page.getByRole('heading', { name: 'Agua sintética: noviembre de 2026 frente a noviembre de 2025' })).toBeVisible();
  await expect(page.getByText('IPC oficial del suministro de agua de red', { exact: true })).toBeVisible();
  await expect(page.getByText('no tu tarifa municipal', { exact: false })).toBeVisible();
  expect(requests[5]).toEqual({ categoryId: 'water', topic: 'water-supply', month: '2026-11', confirmed: true });
  await page.getByText('Fuente y método', { exact: true }).press('Enter');
  await expect(page.getByText(/ECOICOP v2 · código 04411/)).toBeVisible();
  await expect(page.getByRole('link', { name: /Consulta pública de los últimos 36 meses/ })).toHaveAttribute('href',
    'https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/IPC291827?nult=36');
  await expect(page.getByText(/serie IPC291827/u)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tabla 79184 del INE' })).toHaveAttribute('href', 'https://www.ine.es/jaxiT3/Tabla.htm?t=79184');
  for (const theme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await topic.selectOption('food');
  await expect(page.getByText('IPC oficial del suministro de agua de red', { exact: true })).toHaveCount(0);
  await expect(button).toBeDisabled();
  expect(requests).toHaveLength(6);
});

test('offers an earlier official month without changing the date or renewing consent for the user', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
  const requests: unknown[] = [];
  await page.route('**/api/v1/categories', (route) => route.fulfill({ json: { data: [
    { id: 'electricity', name: 'Luz sintética', isIncome: false },
  ] } }));
  await page.route('**/api/v1/reports/category-cpi', (route) => {
    const payload = route.request().postDataJSON();
    requests.push(payload);
    const data = payload.month === '2026-11' ? { status: 'missing-source', suggestedMonth: '2026-10' } : { status: 'missing-local' };
    return route.fulfill({ json: { data } });
  });
  await page.goto('/reports');
  await page.getByText('Comparar gasto con el IPC', { exact: true }).press('Enter');
  const topic = page.getByRole('combobox', { name: 'Índice oficial' });
  const category = page.getByRole('combobox', { name: 'Categoría de gasto', exact: true });
  const comparison = page.getByRole('combobox', { name: 'Comparación', exact: true });
  const consent = page.getByRole('checkbox', { name: /autorizo esta consulta al INE/ });
  const submit = page.getByRole('button', { name: 'Consultar IPC y comparar' });
  await topic.selectOption('electricity');
  await category.selectOption('electricity');
  await comparison.selectOption('twelve-months');
  await consent.check();
  await submit.press('Enter');
  const suggestion = page.getByRole('button', { name: 'Usar octubre de 2026' });
  const month = page.getByLabel('Último mes del periodo reciente');
  await expect(suggestion).toBeVisible();
  await expect(month).toHaveValue('2026-11');
  await expect(page.getByText('Tu historial se comprobará al autorizar otra consulta.', { exact: false })).toBeVisible();
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await suggestion.press('Enter');
  await expect(month).toBeFocused();
  await expect(month).toHaveValue('2026-10');
  await expect(topic).toHaveValue('electricity');
  await expect(category).toHaveValue('electricity');
  await expect(comparison).toHaveValue('twelve-months');
  await expect(consent).not.toBeChecked();
  await expect(submit).toBeDisabled();
  await expect(suggestion).toHaveCount(0);
  expect(requests).toHaveLength(1);
  await consent.check();
  await submit.press('Enter');
  await expect(page.getByText('Faltan meses con actividad registrada', { exact: false })).toBeVisible();
  expect(requests[1]).toEqual({
    categoryId: 'electricity', month: '2026-10', confirmed: true, topic: 'electricity', comparison: 'twelve-months',
  });
});

test('explains why local CPI data cannot be compared without renewing consent', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const reasons = ['selection-unavailable', 'activity-missing', 'non-eur', 'positive-net-spend-missing', 'constructor'];
  const messages = ['Revisa las cuentas y la categoría elegida', 'Revisa el historial', 'no están registrados en euros', 'Revisa los cargos y abonos', 'Los datos ausentes no cuentan como cero'];
  let calls = 0;
  await page.route('**/api/v1/categories', (route) => route.fulfill({ json: { data: [
    { id: 'food', name: 'Compra sintética', isIncome: false },
  ] } }));
  await page.route('**/api/v1/reports/category-cpi', (route) => route.fulfill({ json: {
    data: { status: 'missing-local', reason: reasons[calls++] },
  } }));
  await page.goto('/reports');
  await page.getByText('Comparar gasto con el IPC', { exact: true }).press('Enter');
  await page.getByRole('combobox', { name: 'Categoría de gasto', exact: true }).selectOption('food');
  const consent = page.getByRole('checkbox', { name: /autorizo esta consulta al INE/ });
  const button = page.getByRole('button', { name: 'Consultar IPC y comparar' });
  expect(calls).toBe(0);
  for (const [index, message] of messages.entries()) {
    await consent.check();
    await button.press('Enter');
    await expect(page.getByText(message, { exact: false })).toBeVisible();
    await expect(consent).not.toBeChecked();
    await expect(button).toBeDisabled();
    expect(calls).toBe(index + 1);
  }
  await expect(page.getByText('Variación aproximada ajustada por IPC')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
