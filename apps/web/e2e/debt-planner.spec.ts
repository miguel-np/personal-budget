import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';

test.beforeEach(async ({ request }) => {
  await request.post(fixtureApi + '/__test__/reset');
});

test('registers, compares and exports the selected deterministic debt schedule locally', async ({ page }, testInfo) => {
  const debts: Array<Record<string, unknown>> = [];
  let sequence = 1;

  await page.route('**/api/v1/planning/debts**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const basePath = '/api/v1/planning/debts';

    if (url.pathname === basePath && method === 'GET') {
      return route.fulfill({ json: { data: { debts } } });
    }
    if (url.pathname === basePath && method === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      const id = '00000000-0000-4000-8000-' + String(sequence++).padStart(12, '0');
      const now = '2026-12-12T10:00:00.000Z';
      const created = { ...body, id, status: 'active', createdAt: now, updatedAt: now };
      debts.push(created);
      return route.fulfill({ status: 201, json: { data: created } });
    }
    if (url.pathname.endsWith('/simulate') && method === 'POST') {
      const body = request.postDataJSON() as { currency: string; startMonth: string; monthlyExtraMinor: number; horizonMonths: number; hybridFirstDebtId: string | null };
      const firstDebt = debts[0] as Record<string, unknown> | undefined;
      const rateChanges = (firstDebt?.rateChanges as Array<{ effectiveMonth: string; annualAprBps: number }> | undefined) ?? [];
      const fees = (firstDebt?.capitalizedFees as Array<{ id: string; effectiveMonth: string; amountMinor: number; description?: string }> | undefined) ?? [];
      const appliedFees = fees.map((fee) => ({ ...fee, debtId: String(firstDebt?.id), debtName: String(firstDebt?.name) }));
      const feesTotal = fees.reduce((sum, fee) => sum + fee.amountMinor, 0);
      const appliedApr = (month: string) => rateChanges.reduce(
        (current, change) => change.effectiveMonth <= month ? change.annualAprBps : current,
        Number(firstDebt?.annualAprBps ?? 1_200),
      );
      const appliedRate = (month: string) => [{
        debtId: String(firstDebt?.id),
        debtName: String(firstDebt?.name),
        annualAprBps: appliedApr(month),
      }];
      const scenario = (strategy: 'snowball' | 'avalanche' | 'hybrid', interest: number) => ({
        strategy, status: 'paid_off', currency: body.currency, startMonth: body.startMonth,
        horizonMonths: body.horizonMonths, monthsSimulated: 2,
        initialBalanceMinor: 10_000, finalBalanceMinor: 0,
        monthlyMinimumBudgetMinor: 1_000, monthlyExtraMinor: body.monthlyExtraMinor,
        monthlyPaymentBudgetMinor: 1_000 + body.monthlyExtraMinor,
        priorityOrder: [body.hybridFirstDebtId ?? String(debts[0]?.id)],
        totalCapitalizedFeesMinor: feesTotal, totalInterestAccruedMinor: interest, totalPrincipalAmortizedMinor: 10_000,
        totalPaidMinor: 10_000 + interest, estimatedPayoffDate: '2027-01-31',
        debts: [{
          id: String(debts[0]?.id), name: String(debts[0]?.name), currency: body.currency,
          initialBalanceMinor: 10_000, annualAprBps: Number(firstDebt?.annualAprBps ?? 1_200),
          rateChanges, minimumPaymentMinor: 1_000,
          finalBalanceMinor: 0, totalCapitalizedFeesMinor: feesTotal, totalInterestAccruedMinor: interest,
          totalPrincipalAmortizedMinor: 10_000, totalPaidMinor: 10_000 + interest,
          estimatedPayoffDate: '2027-01-31',
        }],
        monthlySchedule: [
          { month: body.startMonth, openingBalanceMinor: 10_000, interestAccruedMinor: Math.floor(interest / 2), minimumPaymentsMinor: 1_000, additionalPaymentsMinor: body.monthlyExtraMinor, totalPaidMinor: 1_000 + body.monthlyExtraMinor, principalAmortizedMinor: 1_000 + body.monthlyExtraMinor, closingBalanceMinor: 5_000, capitalizedFeesMinor: feesTotal, appliedFees, appliedAprByDebt: appliedRate(body.startMonth) },
          { month: '2027-02', openingBalanceMinor: 5_000, interestAccruedMinor: interest - Math.floor(interest / 2), minimumPaymentsMinor: 1_000, additionalPaymentsMinor: 4_000, totalPaidMinor: 5_000, principalAmortizedMinor: 5_000, closingBalanceMinor: 0, capitalizedFeesMinor: 0, appliedFees: [], appliedAprByDebt: appliedRate('2027-02') },
        ],
        assumptions: ['Interés mensual estimado sobre el saldo inicial.'],
        warnings: [],
      });
      return route.fulfill({
        json: {
          data: {
            currency: body.currency, startMonth: body.startMonth,
            monthlyExtraMinor: body.monthlyExtraMinor, horizonMonths: body.horizonMonths,
            debts, snowball: scenario('snowball', 150),
            avalanche: scenario('avalanche', 100),
            hybrid: body.hybridFirstDebtId ? scenario('hybrid', 120) : null,
            assumptions: ['Interés mensual estimado sobre el saldo inicial.'],
            warnings: [],
          },
        },
      });
    }
    if (url.pathname.startsWith(basePath + '/') && method === 'PATCH') {
      const id = url.pathname.split('/')[5];
      const body = request.postDataJSON() as { status: 'active' | 'archived' };
      const current = debts.find((debt) => debt.id === id);
      if (!current) return route.fulfill({ status: 404, json: { error: { message: 'Not found' } } });
      current.status = body.status;
      return route.fulfill({ json: { data: current } });
    }
    return route.continue();
  });

  await page.goto('/planning');
  await expect(page.getByRole('heading', { name: 'Planificador de deudas' })).toBeVisible();

  await page.getByLabel('Nombre', { exact: true }).fill('Tarjeta sintética');
  await page.getByLabel('Divisa', { exact: true }).fill('EUR');
  await page.getByLabel('Saldo pendiente', { exact: true }).fill('100,00');
  await page.getByLabel('APR nominal anual (%)', { exact: true }).fill('12,00');
  await page.getByLabel('Pago mínimo mensual', { exact: true }).fill('10,00');
  await page.getByRole('button', { name: 'Añadir cambio de APR' }).click();
  await page.getByLabel('Mes efectivo del cambio APR 1').fill('2027-02');
  await page.getByLabel('APR desde ese mes (%) cambio APR 1').fill('24,00');
  const addFee = page.getByRole('button', { name: 'Añadir cargo', exact: true });
  await addFee.press('Enter');
  const feeGroup = page.getByRole('group', { name: 'Cargo 1', exact: true });
  await feeGroup.getByLabel('Mes efectivo').fill('2027-01');
  await feeGroup.getByLabel('Importe', { exact: true }).fill('5,25');
  const description = feeGroup.getByRole('textbox', { name: 'Descripción (opcional)' });
  await description.focus();
  await description.pressSequentially('Cargo de apertura');
  await addFee.press('Enter');
  const removed = page.getByRole('group', { name: 'Cargo 2', exact: true });
  await expect(removed).toBeVisible();
  await removed.getByRole('button', { name: 'Quitar cargo 2' }).press('Enter');
  await expect(removed).toHaveCount(0);
  await expect(description).toHaveValue('Cargo de apertura');
  await page.getByRole('button', { name: 'Añadir deuda' }).press('Enter');

  await expect(page.getByRole('article', { name: 'Tus deudas' }).getByText('Tarjeta sintética', { exact: true })).toBeVisible();
  await page.getByLabel('Deuda inicial para la estrategia híbrida').selectOption({ label: 'Tarjeta sintética' });
  await page.getByLabel('Primer mes simulado').fill('2027-01');
  await page.getByLabel('Importe adicional mensual').fill('5,00');
  await page.getByRole('button', { name: 'Comparar las tres estrategias' }).click();

  await expect(page.getByRole('button', { name: /Avalancha/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Deudas liquidadas' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Evolución mensual de la deuda' })).toBeVisible();
  await expect(page.getByText(/Cargo de apertura/)).toBeVisible();
  await expect(page.getByText('Tarjeta sintética: 24.00 %')).toBeVisible();
  await expect(page.getByText('No se han guardado cambios ni ejecutado pagos.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Descargar calendario CSV' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Descargar libro Excel' })).toBeVisible();

  await page.getByRole('button', { name: /Bola de nieve/ }).click();
  const csvDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar calendario CSV' }).click();
  const csvDownload = await csvDownloadPromise;
  expect(csvDownload.suggestedFilename()).toMatch(/^calendario-amortizacion-bola-de-nieve-\d{4}-\d{2}-\d{2}\.csv$/u);
  const csvPath = testInfo.outputPath('debt-schedule.csv');
  await csvDownload.saveAs(csvPath);
  const csvContent = await readFile(csvPath, 'utf8');
  expect(csvContent.startsWith('\uFEFF')).toBe(true);
  expect(csvContent).toContain('"Bola de nieve";"Deudas liquidadas";"EUR"');
  expect(csvContent).toContain('"Pagos mínimos (EUR)"');
  expect(csvContent).toContain('"Tarjeta sintética: 12.00 %"');
  expect(csvContent).toContain('"Tarjeta sintética: 24.00 %"');
  expect(csvContent).toContain('Tarjeta sintética (2027-01): 5,25 · Cargo de apertura');

  await page.getByRole('button', { name: /Avalancha/ }).click();
  const xlsxDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar libro Excel' }).click();
  const xlsxDownload = await xlsxDownloadPromise;
  expect(xlsxDownload.suggestedFilename()).toMatch(/^calendario-amortizacion-avalancha-\d{4}-\d{2}-\d{2}\.xlsx$/u);
  const xlsxPath = testInfo.outputPath('debt-schedule.xlsx');
  await xlsxDownload.saveAs(xlsxPath);
  const xlsxContent = (await readFile(xlsxPath)).toString('utf8');
  expect(xlsxContent).toContain('name="Resumen"');
  expect(xlsxContent).toContain('name="Calendario"');
  expect(xlsxContent).toContain('name="Por deuda"');
  expect(xlsxContent).toContain('name="Supuestos"');
  expect(xlsxContent).toContain('name="Cargos"');
  expect(xlsxContent).toContain('Cargo de apertura');
  expect(xlsxContent).toContain('2027-02: 24.00 %');

  await page.getByLabel('Importe adicional mensual').fill('6,00');
  await expect(page.getByRole('heading', { name: 'Deudas liquidadas' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Archivar', exact: true }).click();
  await expect(page.getByText('Archivada · excluida de las simulaciones')).toBeVisible();
});

test('keeps keyboard focus in the charges editor after removing a row', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/planning');
  const editor = page.getByRole('group', { name: 'Cargos añadidos al saldo' });
  const add = editor.getByRole('button', { name: 'Añadir cargo' });
  await add.press('Enter');
  await expect(editor.getByRole('group', { name: 'Cargo 1', exact: true }).getByLabel('Mes efectivo')).toBeFocused();
  await add.press('Enter');
  await expect(editor.getByRole('group', { name: 'Cargo 2', exact: true }).getByLabel('Mes efectivo')).toBeFocused();
  await editor.getByRole('button', { name: 'Quitar cargo 1' }).press('Enter');
  await expect(editor.getByRole('button', { name: 'Quitar cargo 2' })).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'Quitar cargo 1' })).toBeFocused();
  await editor.getByRole('button', { name: 'Quitar cargo 1' }).press('Enter');
  await expect(add).toBeFocused();
});

test('keeps focus in the scheduled APR editor after removing a change', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/planning');
  const schedule = page.getByRole('group', { name: 'Cambios programados de APR' });
  const add = schedule.getByRole('button', { name: 'Añadir cambio de APR' });
  await add.press('Enter');
  await expect(schedule.getByLabel('Mes efectivo del cambio APR 1')).toBeFocused();
  await add.press('Enter');
  await expect(schedule.getByLabel('Mes efectivo del cambio APR 2')).toBeFocused();
  await schedule.getByRole('button', { name: 'Eliminar cambio APR 2' }).press('Enter');
  await expect(schedule.getByRole('button', { name: 'Eliminar cambio APR 1' })).toBeFocused();
  await schedule.getByRole('button', { name: 'Eliminar cambio APR 1' }).press('Enter');
  await expect(add).toBeFocused();
});

test('the Assistant links to debt planning without reading debts there, simulating, or writing', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const debtReads: string[] = [];
  const writes: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/planning/debts' && request.method() === 'GET') debtReads.push(path);
    if (path.startsWith('/api/v1/') && request.method() !== 'GET') writes.push(path);
  });
  await page.goto('/assistant');
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
  await page.getByText('Planificar mi dinero', { exact: true }).press('Enter');
  await page.getByRole('link', { name: 'Planificar deudas', exact: true }).press('Enter');
  const task = page.getByRole('region', { name: 'Planificar deudas' });
  await expect(task.getByRole('heading', { name: 'Planificar deudas' })).toBeFocused();
  await expect(task).toContainText('saldo pendiente, la divisa, el tipo nominal anual y el pago mínimo mensual');
  await expect(task).toContainText('no la TAE');
  expect(debtReads).toEqual([]);
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await task.getByRole('link', { name: 'Abrir planificador de deudas' }).press('Enter');
  await expect(page).toHaveURL(/\/planning#planning-debts$/u);
  const title = page.getByRole('heading', { name: 'Planificador de deudas' });
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.goto('/planning');
  await expect(title).toBeVisible();
  await expect(title).not.toBeFocused();
  expect(writes).toEqual([]);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test('distinguishes a failed debt read from a confirmed count: ' + colorScheme, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 850 });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    let release = () => {};
    const retryReady = new Promise<void>(resolve => { release = resolve; });
    const requests: string[] = [];
    const debts = colorScheme === 'light' ? [] : [{
      id: '00000000-0000-4000-8000-000000000001', name: 'Deuda sintética', status: 'active', currency: 'EUR',
      balanceMinor: 10000, annualAprBps: 1200, minimumPaymentMinor: 1000, rateChanges: [], capitalizedFees: [],
    }];
    await page.route('**/api/v1/planning/debts**', async route => {
      requests.push(route.request().method());
      if (requests.length === 1) return route.fulfill({ status: 503, json: { error: { message: 'Comprueba la conexión local.' } } });
      await retryReady;
      return route.fulfill({ json: { data: { debts } } });
    });
    try {
      await page.goto('/planning#planning-debts');
      const list = page.getByRole('article', { name: 'Tus deudas' });
      const heading = list.getByRole('heading', { name: 'Tus deudas' });
      const retry = list.getByRole('button', { name: 'Reintentar consulta de deudas' });
      const empty = list.getByText('Todavía no hay deudas registradas.', { exact: false });
      const simulate = page.getByRole('button', { name: 'Comparar bola de nieve y avalancha', exact: true });
      const name = page.getByLabel('Nombre', { exact: true });
      await expect(list.getByRole('alert')).toContainText('No se pudo consultar la lista de deudas');
      await expect(list.getByRole('alert')).toContainText('Comprueba la conexión local.');
      await expect(empty).toHaveCount(0);
      await expect(list.getByText('0 activas', { exact: true })).toHaveCount(0);
      await expect(simulate).toBeDisabled();
      expect(requests).toEqual(['GET']);

      await name.fill('Borrador conservado');
      await retry.press('Enter');
      await expect(heading).toBeFocused();
      await expect(list.getByRole('status')).toContainText('Cargando deudas locales');
      await expect(empty).toHaveCount(0);
      await expect(list.getByText('0 activas', { exact: true })).toHaveCount(0);
      await name.focus();
      release();
      await expect(list.getByText(debts.length + ' activas', { exact: true })).toBeVisible();
      await expect(list.getByRole('alert')).toHaveCount(0);
      await expect(retry).toHaveCount(0);
      await expect(name).toBeFocused();
      await expect(name).toHaveValue('Borrador conservado');
      if (debts.length === 0) {
        await expect(empty).toBeVisible();
        await expect(simulate).toBeDisabled();
      } else {
        await expect(list.getByText('Deuda sintética')).toBeVisible();
        await expect(empty).toHaveCount(0);
        await expect(simulate).toBeEnabled();
      }
      expect(requests).toEqual(['GET', 'GET']);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    } finally { release(); }
  });
}
