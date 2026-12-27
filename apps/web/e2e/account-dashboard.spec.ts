import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
});

test('account view audits balances and opens movements in the selected account', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Dónde se va el dinero y qué puedo mejorar' })).toBeVisible();

  await page.getByRole('link', { name: /Cuentas/ }).click();
  await expect(page.getByRole('heading', { name: 'Cuentas y saldos' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cuenta sintética', exact: true })).toBeVisible();
  await expect(page.getByText('Patrimonio neto', { exact: true })).toBeVisible();
  await expect(page.getByText('No disponible', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('No se infiere una deuda a partir de un saldo negativo', { exact: false })).toBeVisible();
  await expect(page.getByText('Saldo actual', { exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Ver movimientos' }).first().click();
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();
  await expect(page.locator('.filters-panel select').first()).toHaveValue('synthetic-account-1');
});

test('dashboard shortcuts preserve transfer preview and signed manual movement validation', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Acciones rápidas' })).toBeVisible();

  await expect(page.getByRole('button', { name: 'Registrar transferencia' })).toBeEnabled();
  await page.getByRole('button', { name: 'Registrar transferencia' }).click();
  await expect(page.getByRole('heading', { name: 'Traspaso entre cuentas' })).toBeVisible();
  await page.getByLabel('Importe positivo (EUR)').fill('125,00');
  await page.getByRole('button', { name: 'Previsualizar transferencia' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar transferencia' })).toBeVisible();
  let transferState = await (await request.get('http://127.0.0.1:3000/__test__/state')).json();
  expect(transferState.transferPreviewCount).toBe(1);
  expect(transferState.transferCommitCount).toBe(0);
  await page.getByRole('button', { name: 'Confirmar transferencia' }).click();
  await expect(page.locator('.movement-operation-notice')).toContainText('Transferencia confirmada');
  transferState = await (await request.get('http://127.0.0.1:3000/__test__/state')).json();
  expect(transferState.transferCommitCount).toBe(1);
  expect(transferState.lastTransferPayload).toMatchObject({ sourceAccountId: 'synthetic-account-1', destinationAccountId: 'synthetic-account-transfer-eur', amountMinor: 12500 });

  await page.getByRole('link', { name: /Personal Budget, ir al resumen/ }).click();
  await page.getByRole('button', { name: 'Registrar gasto' }).click();
  await expect(page).toHaveURL(/\/movements$/);
  await expect(page.getByRole('heading', { name: 'Registrar gasto' })).toBeVisible();

  await page.getByLabel(/Importe \(EUR\)/).fill('12,50');
  await page.getByLabel('Concepto').fill('Gasto sintético');
  await page.getByRole('button', { name: 'Previsualizar', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Para registrar un gasto, introduce un importe negativo.');

  await page.getByLabel(/Importe \(EUR\)/).fill('-12,50');
  await page.getByRole('button', { name: 'Previsualizar', exact: true }).click();
  await expect(page.getByText('Previsualización calculada. Los cambios se guardarán cuando confirmes.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar y registrar' })).toBeVisible();

  const state = await (await request.get('http://127.0.0.1:3000/__test__/state')).json();
  expect(state.commitCount).toBe(0);
});

test('dashboard uses an explicit empty state when budget numbers do not raise alerts', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Límites que requieren atención' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sin alertas de límite' })).toBeVisible();
  await expect(page.locator('.signal-note').filter({ hasText: 'Las alertas se ordenan primero por saldo negativo' })).toBeVisible();
});


const accountScope = { accountIds: ['synthetic-account-1', 'synthetic-account-transfer-eur', 'synthetic-account-2'] };
const october = '/?startDate=2026-10-01&endDate=2026-10-31';

test('dashboard explains small expenses and opens the related source movement', async ({ page }) => {
  await page.route('**/api/v1/insights/small-expenses**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ accountScope, data: {
        period: { startDate: '2026-10-01', endDate: '2026-10-31' }, thresholdMajor: 5,
        totalSmallExpenseGroups: 1, returnedGroups: 1, truncatedGroupCount: 0,
        groups: [{
          payeeLabel: 'cafeteria sin categoria sintetica', payeeVariants: ['Cafetería sin categoría sintética'],
          accountId: 'synthetic-account-1', accountName: 'Cuenta sintética', categoryId: null, categoryName: 'Sin categoría',
          currencyCode: 'EUR', thresholdMinor: 500, occurrenceCount: 1, grossAmountMinor: 300,
          refundCount: 0, refundAmountMinor: 0, netObservedAmountMinor: 300,
          firstDate: '2026-10-15', lastDate: '2026-10-15', weeklyEvolution: [], monthlyEvolution: [], annualEvolution: [],
          recurrence: null, sourceTransactionCount: 1, sourceTransactionIdsTruncated: false, warnings: [],
        }],
        limitations: [],
      } }),
    });
  });
  await page.goto(october);
  await expect(page.getByRole('heading', { name: 'Pequeños gastos que se acumulan' })).toBeVisible();
  await expect(page.getByText(/Bruto observado: 3,00/)).toBeVisible();
  await expect(page.getByText(/Movimientos fuente: 1/)).toBeVisible();
  await page.getByRole('button', { name: /Ver movimientos relacionados/ }).click();
  await expect(page).toHaveURL(/\/movements$/);
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();
  await expect(page.getByText('Cafetería sin categoría sintética')).toBeVisible();
});

test('dashboard shows the applied small-expense threshold in each native currency', async ({ page }) => {
  const group = {
    accountId: 'synthetic-account-1', accountName: 'Cuenta sintética', categoryId: null, categoryName: 'Sin categoría',
    occurrenceCount: 1, refundCount: 0, refundAmountMinor: 0,
    firstDate: '2026-10-15', lastDate: '2026-10-15', weeklyEvolution: [], monthlyEvolution: [], annualEvolution: [],
    recurrence: null, sourceTransactionCount: 1, sourceTransactionIdsTruncated: false, warnings: [],
  };
  const cases = [
    { name: 'Umbral de yenes', currencyCode: 'JPY', thresholdMinor: 5, observed: 3, displayed: /Umbral aplicado por cargo: 5\s*(?:JPY|¥)\./u },
    { name: 'Umbral de dinares', currencyCode: 'KWD', thresholdMinor: 5000, observed: 3000, displayed: /Umbral aplicado por cargo: 5,000\s*KWD\./u },
    { name: 'Umbral de euros', currencyCode: 'EUR', thresholdMinor: 500, observed: 300, displayed: /Umbral aplicado por cargo: 5,00\s*€\./u },
    { name: 'Umbral sin divisa', currencyCode: 'XXX', thresholdMinor: 500, observed: 300, displayed: /Umbral por cargo no disponible\./u },
    { name: 'Umbral de divisa no identificada', currencyCode: 'ZZZ', thresholdMinor: 500, observed: 300, displayed: /Umbral por cargo no disponible\./u },
  ];
  const writes: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.route('**/api/v1/insights/small-expenses?*', (route) => route.fulfill({ json: { accountScope,
    data: {
      period: { startDate: '2026-10-01', endDate: '2026-10-31' }, thresholdMajor: 5,
      totalSmallExpenseGroups: cases.length, returnedGroups: cases.length, truncatedGroupCount: 0, limitations: [],
      groups: cases.map(({ name, currencyCode, thresholdMinor, observed }) => ({
        ...group, payeeLabel: name, payeeVariants: [name], currencyCode, thresholdMinor,
        grossAmountMinor: observed, netObservedAmountMinor: observed,
      })),
    },
  } }));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(october);
  const panel = page.getByRole('article', { name: 'Pequeños gastos que se acumulan' });
  for (const { name, displayed } of cases) {
    await expect(panel.locator('.comparison-row').filter({ hasText: name })).toContainText(displayed);
  }
  const row = (name: string) => panel.locator('.comparison-row').filter({ hasText: name });
  await expect(row('Umbral de yenes')).toContainText(/Bruto observado: 3\s*(?:JPY|¥).*Neto observado: 3\s*(?:JPY|¥)/u);
  await expect(row('Umbral de dinares')).toContainText(/Bruto observado: 3,000\s*KWD.*Neto observado: 3,000\s*KWD/u);
  await expect(row('Umbral de euros')).toContainText(/Bruto observado: 3,00\s*€/u);
  expect(writes).toEqual([]);
});

test('dashboard keeps native precision for refunds, estimates and trends and hides a changed account scope', async ({ page }) => {
  const period = { startDate: '2026-10-01', endDate: '2026-10-31' };
  const evolution = [{ period: '2026', grossAmountMinor: 7501 }];
  let changed = false;
  await page.route('**/api/v1/insights/small-expenses?*', route => route.fulfill({ json: {
    accountScope: changed ? { accountIds: ['another-account'] } : accountScope,
    data: {
      period, thresholdMajor: 5, limitations: [], truncatedGroupCount: 0,
      groups: [{
        accountId: 'synthetic-account-1', accountName: 'Cuenta sintética', categoryName: 'Café',
        payeeLabel: 'Ejemplo trimestral', payeeVariants: [], currencyCode: 'KWD', thresholdMinor: 5000,
        occurrenceCount: 3, grossAmountMinor: 7501, refundAmountMinor: 501, netObservedAmountMinor: 7000,
        firstDate: period.startDate, lastDate: period.endDate, warnings: [], sourceTransactionCount: 4,
        weeklyEvolution: evolution, monthlyEvolution: evolution, annualEvolution: evolution,
        recurrence: { occurrenceCount: 3, annualizedEstimateMinor: 91255 },
      }],
    },
  } }));
  await page.goto(october);
  const panel = page.getByRole('article', { name: 'Pequeños gastos que se acumulan' });
  await expect(panel).toContainText(/Posibles reembolsos: 0,501\s*KWD.*Neto observado: 7,000\s*KWD/u);
  await expect(panel).toContainText(/Coste anual estimado \(no observado\): 91,255\s*KWD/u);
  await panel.getByText('Ver evolución semanal, mensual y anual').click();
  await expect(panel.getByText(/2026 7,501\s*KWD/u)).toHaveCount(3);
  changed = true;
  await page.reload();
  await expect(panel).toContainText('No se pudo verificar el periodo o las cuentas');
  await expect(panel.getByText('Ejemplo trimestral')).toHaveCount(0);
});
