import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('CPI requires separate consent and mapping for food and electricity', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
  const requests: unknown[] = [];
  await page.route('**/api/v1/categories', (route) => route.fulfill({ json: { data: [
    { id: 'food', name: 'Supermercado sintético', isIncome: false },
    { id: 'electricity', name: 'Luz sintética', isIncome: false },
    { id: 'salary', name: 'Nómina sintética', isIncome: true },
  ] } }));
  await page.route('**/api/v1/reports/category-cpi', (route) => {
    const request = route.request().postDataJSON();
    requests.push(request);
    const electricity = request.topic === 'electricity';
    const table = electricity ? '76127' : '76125';
    return route.fulfill({ json: { data: {
      ...(request.comparison === 'twelve-months' ? { comparison: 'twelve-months', previousStartMonth: '2024-12', currentStartMonth: '2025-12' } : {}),
      status: 'ready', category: electricity ? 'Luz sintética' : 'Supermercado sintético', month: '2026-11', previousMonth: '2025-11',
      previousExpenseMinor: 10_000, currentExpenseMinor: 12_000, scopeLabel: 'Cuentas incluidas', previousIndex: 100, currentIndex: 110,
      nominalPercent: 20, indexPercent: 10, adjustedPercent: 9.0909, downloadedAt: '2026-12-12', checkedAt: '2026-12-14',
      series: { agency: 'INE', seriesCode: electricity ? 'IPC291023' : 'IPC290755', indexBase: 2025, table, attribution: 'Fuente: INE.',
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
  await page.getByRole('checkbox', { name: /autorizo esta consulta al INE/ }).check();
  await button.press('Enter');
  await expect(page.getByRole('heading', { name: 'Supermercado sintético: 2026-11 frente a 2025-11' })).toBeVisible();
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
  await expect(button).toBeDisabled();
  await page.getByRole('checkbox', { name: /autorizo esta consulta al INE/ }).check();
  await button.press('Enter');
  await expect(page.getByRole('heading', { name: 'Supermercado sintético: 2025-12 a 2026-11 frente a 2024-12 a 2025-11' })).toBeVisible();
  expect(requests[1]).toEqual({ categoryId: 'food', month: '2026-11', confirmed: true, comparison: 'twelve-months' });
  await page.getByLabel('Último mes del periodo reciente').fill('2026-10');
  await expect(page.getByRole('heading', { name: 'Supermercado sintético: 2025-12 a 2026-11 frente a 2024-12 a 2025-11' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Supermercado sintético: 2026-11 frente a 2025-11' })).toHaveCount(0);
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
  expect(requests).toHaveLength(2);
  await consent.check();
  await button.press('Enter');
  await expect(page.getByText('IPC oficial de electricidad', { exact: true })).toBeVisible();
  await expect(page.getByText('no tu tarifa ni el consumo', { exact: false })).toBeVisible();
  expect(requests[2]).toEqual({
    categoryId: 'electricity', topic: 'electricity', month: '2026-10', confirmed: true, comparison: 'twelve-months',
  });
  await topic.selectOption('food');
  await expect(page.getByText('IPC oficial de electricidad', { exact: true })).toHaveCount(0);
  await expect(button).toBeDisabled();
  expect(requests).toHaveLength(3);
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
