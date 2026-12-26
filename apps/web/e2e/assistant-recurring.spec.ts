import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request, page }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.clock.setFixedTime(new Date('2027-03-12T12:00:00Z'));
});

test('finds local patterns and preserves the period and scope when opening small expenses', async ({ page, request }) => {
  const scope = await request.put('http://127.0.0.1:3000/api/v1/preferences/accounts', {
    data: { mode: 'selected', accountIds: ['synthetic-account-1'] },
  });
  expect(scope.ok()).toBe(true);
  const smallExpenseCalls: string[] = [];
  await page.route('**/api/v1/insights/small-expenses?*', (route) => {
    const source = route.request();
    expect(source.method()).toBe('GET');
    smallExpenseCalls.push(new URL(source.url()).search);
    return route.fulfill({ json: {
      accountScope: { accountIds: ['synthetic-account-1'] },
      data: { period: { startDate: '2026-10-01', endDate: '2027-03-12' }, thresholdMajor: 5, groups: [], limitations: [], truncatedGroupCount: 0 },
    } });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  let calls = 0;
  let external = 0;
  await page.route('**/api/v1/assistant/chat', async (route) => { external += 1; await route.abort(); });
  await page.route('**/api/v1/insights/recurring?*', async (route) => {
    calls += 1;
    const url = new URL(route.request().url());
    expect(route.request().method()).toBe('GET');
    expect(url.searchParams.get('startDate')).toBe('2026-10-01');
    expect(url.searchParams.get('endDate')).toBe('2027-03-12');
    await route.fulfill({ json: { data: [{
      payee: 'internet', payeeVariants: ['Internet sintético'], accountId: 'demo', categoryId: null,
      currencyCode: 'EUR', occurrenceCount: 3, firstDate: '2026-12-03', lastDate: '2027-02-03',
      dates: ['2026-12-03', '2027-01-03', '2027-02-03'], meanAbsoluteAmountMinor: 2300,
      estimatedIntervalDays: 31, refundsExcluded: 1,
    }], sourceRecords: 5, accountScope: { label: 'Cuentas seleccionadas: Cuenta sintética', accountIds: ['demo'], accountNames: ['Cuenta prueba'] } } });
  });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar cargos recurrentes' });
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
  await page.getByRole('link', { name: 'Encontrar cargos que se repiten', exact: true }).press('Enter');
  await expect(panel.getByRole('heading', { name: 'Revisar cargos recurrentes' })).toBeFocused();
  expect(calls).toBe(0);
  await panel.getByRole('button', { name: 'Buscar posibles recurrencias' }).press('Enter');
  await expect(panel).toContainText('1 posible patrón');
  await expect(panel).toContainText('Cuenta prueba');
  await expect(panel).toContainText('Intervalo estimado: 31 días');
  await panel.getByText('Ver fechas de Internet sintético').press('Enter');
  await expect(panel.getByText('Abonos no incluidos en la media: 1.')).toBeVisible();
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  expect(external).toBe(0);
  await expect(panel.getByRole('link', { name: 'Ver todos los movimientos del periodo' }))
    .toHaveAttribute('href', '/movements?startDate=2026-10-01&endDate=2027-03-12');
  const summaryLink = panel.getByRole('link', { name: 'Ver pequeños gastos en Resumen' });
  const query = '?startDate=2026-10-01&endDate=2027-03-12';
  await expect(summaryLink).toHaveAttribute('href', '/' + query + '#pequenos-gastos');
  expect(smallExpenseCalls).toEqual([]);
  await summaryLink.press('Enter');
  const heading = page.getByRole('heading', { name: 'Pequeños gastos que se acumulan' });
  await expect(heading).toBeFocused();
  const report = page.getByRole('article', { name: 'Pequeños gastos que se acumulan' });
  await expect(report).toContainText('Cuentas seleccionadas: Cuenta sintética');
  await expect(report).toContainText('No se han detectado pequeños gastos agrupables');
  expect(smallExpenseCalls).toEqual([query]);
  expect(external).toBe(0);
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(report).toContainText('No se han detectado pequeños gastos agrupables');
  await expect(heading).not.toBeFocused();
});

test('distinguishes a service error, no data and insufficient patterns', async ({ page }) => {
  let records = -1;
  await page.route('**/api/v1/insights/recurring?*', async (route) => {
    if (records === -1) return route.fulfill({ status: 503 });
    return route.fulfill({ json: { data: [], sourceRecords: records, accountScope: { label: 'Cuentas sintéticas', accountIds: [], accountNames: [] } } });
  });
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar cargos recurrentes' });
  await panel.getByRole('button', { name: 'Buscar posibles recurrencias' }).click();
  await expect(panel.getByRole('alert')).toContainText('No se pudo consultar el historial');
  records = 0;
  await panel.getByRole('button', { name: 'Volver a buscar' }).click();
  await expect(panel).toContainText('No hay movimientos en el periodo');
  await expect(panel.getByRole('link', { name: 'Ver pequeños gastos en Resumen' })).toHaveCount(0);
  records = 2;
  await panel.getByRole('button', { name: 'Buscar posibles recurrencias' }).click();
  await expect(panel).toContainText('No se detectaron patrones suficientes');
  await expect(panel.getByRole('link', { name: 'Ver pequeños gastos en Resumen' })).toBeVisible();
});

test('does not focus the small-expense section on a normal summary visit or invalid dated link', async ({ page }) => {
  await page.route('**/api/v1/insights/small-expenses?*', (route) =>
    route.fulfill({ json: { data: { groups: [], limitations: [], truncatedGroupCount: 0 } } }));
  for (const href of ['/', '/?startDate=2027-02-31&endDate=2027-03-12#pequenos-gastos']) {
    await page.goto(href);
    const heading = page.getByRole('heading', { name: 'Pequeños gastos que se acumulan' });
    await expect(heading).toBeVisible();
    await expect(heading).not.toBeFocused();
  }
});

test('opens category movements for the observed dates without narrowing the account scope or leaking search terms', async ({ page, request }) => {
  const accountIds = ['synthetic-account-1'];
  await request.put('http://127.0.0.1:3000/api/v1/preferences/accounts', { data: { mode: 'selected', accountIds } });
  await page.setViewportSize({ width: 320, height: 640 });
  const calls: string[] = [];
  let recurringReads = 0;
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/v1/') && (req.method() !== 'GET' || url.pathname === '/api/v1/assistant/chat')) calls.push(req.url());
    if (url.pathname === '/api/v1/insights/recurring') recurringReads += 1;
  });
  const observed = {
    payee: 'mercado', payeeVariants: ['Mercado sintético'], accountId: accountIds[0], categoryId: 'synthetic-food',
    currencyCode: 'EUR', occurrenceCount: 3, firstDate: '2026-12-03', lastDate: '2027-02-03',
    dates: ['2026-12-03', '2027-01-03', '2027-02-03'], meanAbsoluteAmountMinor: 2300,
    estimatedIntervalDays: 31, refundsExcluded: 0,
  };
  await page.route('**/api/v1/insights/recurring?*', (route) => route.fulfill({ json: {
    data: [
      { ...observed, cadenceChanged: false },
      { ...observed, categoryId: null, currencyCode: 'GBP', cadenceChanged: true, occurrenceCount: 4,
        firstDate: '2026-10-03', lastDate: '2027-02-03', estimatedIntervalDays: null,
        dates: ['2026-10-03', '2026-11-03', '2026-12-03', '2027-02-03'] },
      { ...observed, categoryId: 'synthetic-restaurants', firstDate: '2026-09-01' },
      { ...observed, categoryId: 99 },
    ],
    sourceRecords: 9, accountScope: { label: 'Cuentas seleccionadas: Cuenta sintética', accountIds, accountNames: ['Cuenta prueba'] },
  } }));
  await page.goto('/assistant');
  const panel = page.getByRole('region', { name: 'Revisar cargos recurrentes' });
  await panel.getByRole('button', { name: 'Buscar posibles recurrencias' }).press('Enter');
  const disclosures = panel.getByText('Ver fechas de Mercado sintético', { exact: true });
  await expect(disclosures).toHaveCount(4);
  for (const summary of await disclosures.all()) await summary.press('Enter');
  const note = panel.getByText('El último intervalo fue distinto de los anteriores. Puede haber cambiado la frecuencia o faltar movimientos en el historial.', { exact: true });
  await expect(note).toBeVisible();
  await expect(disclosures.nth(1).locator('..')).toContainText('Puede haber cambiado la frecuencia');
  const link = panel.getByRole('link', { name: /^Ver movimientos de la categoría/u });
  const filters = '/movements?startDate=2026-12-03&endDate=2027-02-03&categoryId=synthetic-food';
  await expect(link).toHaveAccessibleName('Ver movimientos de la categoría · Mercado sintético · Cuenta prueba · EUR');
  await expect(link).toHaveAttribute('href', filters);
  await expect(panel).toContainText('Pueden aparecer otros movimientos; no se filtra por comercio ni divisa.');
  await expect(panel.getByRole('link', { name: 'Ver todos los movimientos del periodo' }))
    .toHaveAttribute('href', '/movements?startDate=2026-10-01&endDate=2027-03-12');
  await disclosures.first().focus();
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  const movements = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/v1/transactions');
  await page.keyboard.press('Enter');
  const response = await movements;
  expect(response.ok()).toBe(true);
  await expect(page).toHaveURL(filters);
  const params = new URL(response.url()).searchParams;
  expect(params.get('startDate')).toBe('2026-12-03');
  expect(params.get('endDate')).toBe('2027-02-03');
  expect(params.get('categoryId')).toBe('synthetic-food');
  expect(params.has('accountId')).toBe(false);
  expect(params.has('search')).toBe(false);
  const { data } = await response.json() as { data: { account: string; category: string }[] };
  expect(data.length).toBeGreaterThan(0);
  expect(data.every((entry) => entry.account === 'synthetic-account-1' && entry.category === 'synthetic-food')).toBe(true);
  await expect(page.getByRole('heading', { name: 'Movimientos', level: 1 })).toBeFocused();
  expect(recurringReads).toBe(1);
  expect(calls).toEqual([]);
});
