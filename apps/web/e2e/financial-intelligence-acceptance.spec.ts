import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

test('financial intelligence exposes evidence and persists review state without local AI', async ({ page }) => {
  await page.goto('/intelligence');
  await expect(page.getByRole('heading', { name: 'Hallazgos', level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sección no encontrada' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar' })).toBeVisible();
  const finding = page.locator('.intelligence-card').filter({ hasText: 'Hay movimientos pendientes de clasificar' });
  await expect(finding.getByText(/Fuente: finance-core\.normalizeTransactions/)).toBeHidden();
  const evidence = finding.getByText('Ver evidencia y criterio');
  await evidence.focus();
  await evidence.press('Enter');
  await expect(finding.getByText(/Fuente: finance-core\.normalizeTransactions/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Explicar con IA local' })).toHaveCount(0);
  await page.locator('.intelligence-card').filter({ hasText: 'Hay movimientos pendientes de clasificar' }).getByRole('button', { name: 'Marcar útil' }).click();
  await expect(page.locator('.form-alert.success')).toContainText('Hallazgo marcado como útil.');
  await expect(page.getByRole('heading', { name: 'Hallazgos', exact: true })).toBeFocused();
  await page.getByLabel('Estado de revisión').selectOption('reviewed');
  await expect(page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar' })).toBeVisible();
  await expect(page.getByText('Útil confirmado', { exact: true })).toBeVisible();
});

test('dashboard turns existing analyses into traceable financial decisions', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Decide qué hacer ahora' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Qué merece tu atención' })).toBeVisible();
  await expect(page.getByText('Hay movimientos sintéticos sin categoría en el periodo. No se aplican categorías automáticamente.')).toBeVisible();
  const uncategorizedFinding = page.locator('.decision-item')
    .filter({ hasText: 'Hay movimientos sintéticos sin categoría en el periodo.' });
  await uncategorizedFinding.getByText('Ver evidencia y criterio').click();
  await expect(uncategorizedFinding.getByText(/Fuente: finance-core\.normalizeTransactions/)).toBeVisible();
  await expect(uncategorizedFinding).toContainText('Periodo:');
  await expect(uncategorizedFinding).toContainText('Ámbito: Todas las cuentas abiertas');
  await expect(uncategorizedFinding).toContainText('Motivo de prioridad: Prioridad informativa en el fixture sintético.');
  await expect(uncategorizedFinding).toContainText('Importe asociado a la señal');
  await expect(page.getByRole('heading', { name: 'Próximos cargos e ingresos' })).toBeVisible();
  await expect(page.getByText('Compromiso sintético')).toBeVisible();
  await expect(page.getByText(/Estas cifras mensuales son estimaciones derivadas del historial compatible/)).toBeVisible();
  const transactionRequest = page.waitForRequest((request) => request.url().includes('/api/v1/transactions?'));
  await page.getByRole('button', { name: 'Ver movimientos' }).click();
  const query = new URL((await transactionRequest).url()).searchParams;
  expect(query.get('uncategorized')).toBe('true');
  await expect(page).toHaveURL('/movements');
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();
  await expect(page.getByText('Cafetería sin categoría sintética')).toBeVisible();
});

test('new merchant review is reversible and opens the exact linked transaction', async ({ page }) => {
  await page.goto('/intelligence');
  const merchantFinding = page.locator('.intelligence-card').filter({ hasText: 'Comercio nuevo para revisar: Supermercado sintético' });
  await expect(merchantFinding.getByText('Clasificación local: Pendiente de confirmar')).toBeVisible();
  await expect(merchantFinding.getByText('Cuenta sintética')).toBeVisible();
  await expect(merchantFinding.getByText('Alimentación sintética')).toBeVisible();
  await merchantFinding.getByRole('button', { name: 'Lo reconozco', exact: true }).click();
  await expect(merchantFinding.getByText('Clasificación local: Comercio reconocido')).toBeVisible();
  await merchantFinding.getByRole('button', { name: 'No lo reconozco', exact: true }).click();
  await expect(merchantFinding.getByText('Clasificación local: Comercio no reconocido')).toBeVisible();
  await merchantFinding.locator('summary').filter({ hasText: 'Historial de clasificación' }).click();
  await expect(merchantFinding.locator('.intelligence-merchant-review ol li').filter({ hasText: 'Actual' })).toContainText('Comercio no reconocido');
  await expect(merchantFinding.locator('.intelligence-merchant-review ol li')).toHaveCount(2);
  await merchantFinding.getByRole('button', { name: 'Deshacer' }).click();
  await expect(merchantFinding.getByText('Clasificación local: Comercio reconocido')).toBeVisible();
  await expect(merchantFinding.locator('.intelligence-merchant-review ol li').filter({ hasText: 'Por rehacer' })).toContainText('Comercio no reconocido');
  await merchantFinding.getByRole('button', { name: 'Rehacer' }).click();
  await expect(merchantFinding.getByText('Clasificación local: Comercio no reconocido')).toBeVisible();
  await page.reload();
  const persistedMerchantFinding = page.locator('.intelligence-card').filter({ hasText: 'Comercio nuevo para revisar: Supermercado sintético' });
  await expect(persistedMerchantFinding.getByText('Clasificación local: Comercio no reconocido')).toBeVisible();
  await expect(persistedMerchantFinding.locator('.intelligence-merchant-review ol li').filter({ hasText: 'Actual' })).toContainText('Comercio no reconocido');
  const fixtureState = await page.context().request.get(fixtureApi + '/__test__/state');
  expect((await fixtureState.json()).transactionWrites).toBe(0);
  await persistedMerchantFinding.getByRole('button', { name: 'Abrir movimientos señalados (1)' }).click();
  await expect(page).toHaveURL('/movements');
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();
  await expect(page.locator('.finding-transaction-filter')).toContainText('Mostrando 1 operación concreta vinculada');
  await expect(page.getByText('Supermercado sintético')).toBeVisible();
});


test('dashboard keeps planning visible when the findings service fails', async ({ page }) => {
  await page.route('**/api/v1/intelligence/findings**', (route) => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'SYNTHETIC_FAILURE', message: 'El servicio de hallazgos no está disponible.' } }),
  }));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Qué merece tu atención' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'El servicio de hallazgos no está disponible.' })).toBeVisible();
  await expect(page.getByText('Compromiso sintético')).toBeVisible();
  await expect(page.getByText(/Estas cifras mensuales son estimaciones derivadas/)).toBeVisible();
});

test('dashboard keeps findings visible when the planning service fails', async ({ page }) => {
  await page.route('**/api/v1/planning**', (route) => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'SYNTHETIC_FAILURE', message: 'El servicio de planificación no está disponible.' } }),
  }));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Próximos cargos e ingresos' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'El servicio de planificación no está disponible.' })).toBeVisible();
  await expect(page.getByText('Hay movimientos sintéticos sin categoría en el periodo. No se aplican categorías automáticamente.')).toBeVisible();
  await page.locator('.decision-item').filter({ hasText: 'Hay movimientos sintéticos sin categoría en el periodo.' }).getByText('Ver evidencia y criterio').click();
  await expect(page.getByText('Motivo de prioridad: Prioridad informativa en el fixture sintético.')).toBeVisible();
});

test('dashboard labels annualized small-expense cost as estimated only when cadence is supported', async ({ page }) => {
  let annualizedEstimateMinor: number | null = 2_433;
  await page.route('**/api/v1/insights/small-expenses**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ accountScope: { accountIds: ['synthetic-account-1', 'synthetic-account-transfer-eur', 'synthetic-account-2'] }, data: {
      period: { startDate: '2026-10-01', endDate: '2026-12-01' },
      thresholdMajor: 5,
      totalSmallExpenseGroups: 1,
      returnedGroups: 1,
      truncatedGroupCount: 0,
      groups: [{
        payeeLabel: 'cafeteria sintetica',
        payeeVariants: ['Cafetería sintética'],
        accountId: 'synthetic-account-1',
        accountName: 'Cuenta sintética',
        categoryId: 'synthetic-category',
        categoryName: 'Comida',
        currencyCode: 'EUR',
        thresholdMinor: 500,
        occurrenceCount: 3,
        grossAmountMinor: 600,
        refundCount: 0,
        refundAmountMinor: 0,
        netObservedAmountMinor: 600,
        firstDate: '2026-10-01',
        lastDate: '2026-12-01',
        weeklyEvolution: [],
        monthlyEvolution: [],
        annualEvolution: [],
        recurrence: {
          occurrenceCount: 3,
          estimatedIntervalDays: 30,
          estimatedFrequency: 'mensual',
          meanChargeMinor: 200,
          amountDeviationPercent: 0,
          intervalDeviationPercent: 0,
          cadenceChanged: false,
          annualizedEstimateMinor,
          annualizationRule: annualizedEstimateMinor === null ? null : 'mean-charge-times-365-divided-by-estimated-interval-days',
          reviewSuggested: false,
          confidence: 'candidate_only',
          warnings: [],
        },
        sourceTransactionCount: 3,
        sourceTransactionIdsTruncated: false,
        warnings: [],
      }],
      limitations: [],
    } }),
  }));
  await page.goto('/?startDate=2026-10-01&endDate=2026-12-01');
  await expect(page.getByText(/Coste anual estimado \(no observado\):/)).toBeVisible();

  annualizedEstimateMinor = null;
  await page.reload();
  await expect(page.getByText(/No se estima un coste anual:/)).toBeVisible();
  await expect(page.getByText(/Coste anual estimado \(no observado\):/)).toHaveCount(0);
});

test('dashboard explains partial finding coverage separately from service errors', async ({ page }) => {
  await page.route('**/api/v1/intelligence/findings**', async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.warnings = ['El historial comparable disponible es parcial.'];
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/');
  const coverageNotice = page.getByRole('status').filter({ hasText: 'Cobertura parcial del análisis' });
  await expect(coverageNotice).toContainText('El historial comparable disponible es parcial.');
});

test('dashboard preserves current commitments when the next-month planning request fails', async ({ page }) => {
  await page.route('**/api/v1/planning**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('month')) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'SYNTHETIC_FAILURE', message: 'El siguiente mes no está disponible.' } }),
      });
      return;
    }
    await route.continue();
  });
  await page.goto('/');
  await expect(page.getByText('Compromiso sintético')).toBeVisible();
  const planningWarning = page.getByRole('status').filter({ hasText: 'Limitaciones de la previsión' });
  await expect(planningWarning).toContainText('No se pudo cargar el mes siguiente; la agenda muestra solo los datos disponibles.');
});


test('findings name the destination before navigation and preserve the linked dates', async ({ page }) => {
  const title = 'Cambio sintético en el gasto';
  const period = { startDate: '2026-05-01', endDate: '2026-05-31' };
  await page.route('**/api/v1/intelligence/findings?*', async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    const existing = payload.data.findings.find((finding: { navigationTarget: string }) => finding.navigationTarget === '/movements');
    await route.fulfill({ response, json: { ...payload, data: { ...payload.data, findings: [
      { ...existing, id: 'report-link', type: 'expense-change', title, period, navigationTarget: '/reports', relatedTransactions: undefined },
      { ...existing, id: 'movements-link', title: 'Movimientos sintéticos para revisar', period, navigationTarget: '/movements', relatedTransactions: undefined },
    ] } } });
  });

  await page.goto('/intelligence');
  const card = (name: string) => page.locator('.intelligence-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const report = card(title).getByRole('button', { name: 'Ver informe del periodo', exact: true });
  const movements = card('Movimientos sintéticos para revisar').getByRole('button', { name: 'Ver movimientos del periodo', exact: true });
  await expect(report).toBeVisible();
  await expect(movements).toBeVisible();
  await report.press('Enter');
  await expect(page).toHaveURL('/reports?startDate=2026-05-01&endDate=2026-05-31');
  await page.goBack();
  await expect(movements).toBeVisible();
  const request = page.waitForRequest((entry) => new URL(entry.url()).pathname === '/api/v1/transactions');
  await movements.press('Enter');
  await expect(page).toHaveURL('/movements');
  const dates = new URL((await request).url()).searchParams;
  expect(dates.get('startDate')).toBe(period.startDate);
  expect(dates.get('endDate')).toBe(period.endDate);
});

test('uses the unit of financial evidence instead of guessing from the label', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const calls: string[] = [];
  page.on('request', (entry) => {
    if (new URL(entry.url()).pathname.startsWith('/api/')) calls.push(entry.method());
  });
  const threshold = 'Umbral de activación';
  const observed = 'Valor observado en el periodo';
  const inflow = 'Entrada sin categoría';
  const chargeLimit = 'Límite por cargo';
  const observations = 'Observaciones históricas válidas';
  const evidence = (label: string, value: number) => ({ label, value, source: 'finance-core', rule: 'Evidencia sintética.' });
  await page.route('**/api/v1/intelligence/findings?*', async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    const common = { ...payload.data.findings[0], relatedTransactions: undefined, merchantReview: undefined };
    const findings = [
      { ...common, id: 'frequency-units', type: 'financial-anomaly', title: 'Frecuencia sintética',
        metrics: { anomalyKind: 'frequency-change', triggerThresholdCount: 3 }, impactMinor: null, currency: 'EUR',
        evidence: [evidence(threshold, 3)] },
      { ...common, id: 'amount-units', type: 'financial-anomaly', title: 'Importe agregado sintético',
        metrics: { anomalyKind: 'category-change', currentMinor: 12345, triggerThresholdMinor: 5000, historicalObservationCount: 5 }, impactMinor: 12345, currency: 'KWD',
        evidence: [evidence(observed, 12345), evidence(threshold, 5000), evidence(observations, 5)] },
      { ...common, id: 'inflow-units', type: 'pending-categorization', title: 'Entrada sintética',
        metrics: { unclassifiedInflowMinor: 9876 }, impactMinor: 9876, currency: 'GBP',
        evidence: [evidence(inflow, 9876)] },
      { ...common, id: 'charge-units', type: 'financial-anomaly', title: 'Cargos sintéticos',
        metrics: { anomalyKind: 'repeated-small-charges', maximumChargeMinor: 1000 }, impactMinor: 1000, currency: 'EUR',
        evidence: [evidence(chargeLimit, 1000)] },
    ];
    await route.fulfill({ response, json: { ...payload, data: { ...payload.data, findings } } });
  });

  await page.goto('/intelligence');
  const card = (name: string) => page.locator('.intelligence-card').filter({
    has: page.getByRole('heading', { name, exact: true }),
  });
  await expect(card('Frecuencia sintética')).toBeVisible();
  const priorRequests = calls.length;
  for (const [name, expectations] of [
    ['Frecuencia sintética', [[threshold, '3']]],
    ['Importe agregado sintético', [[observed, /123,45\s*KWD/u], [threshold, /50,00\s*KWD/u], [observations, '5']]],
    ['Entrada sintética', [[inflow, /98,76\s*GBP/u]]],
    ['Cargos sintéticos', [[chargeLimit, /10,00\s*€/u]]],
  ] as const) {
    const current = card(name);
    const detail = current.getByText('Ver evidencia y criterio', { exact: true });
    await detail.press('Enter');
    await expect(detail).toBeFocused();
    for (const [label, expected] of expectations) {
      await expect(current.getByText(label, { exact: true }).locator('..').locator('dd')).toHaveText(expected);
    }
  }
  expect(calls).toHaveLength(priorRequests);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
