import { expect, test } from '@playwright/test';
const fixtureApi = 'http://127.0.0.1:3000';
const auditedSections = [
  { route: '/', heading: 'Resumen financiero' },
  { route: '/movements', heading: 'Movimientos' },
  { route: '/accounts', heading: 'Cuentas' },
  { route: '/patrimony', heading: 'Patrimonio y documentos' },
  { route: '/reports', heading: 'Informes' },
  { route: '/budgets', heading: 'Presupuestos' },
  { route: '/planning', heading: 'Planificación' },
  { route: '/intelligence', heading: 'Inteligencia financiera' },
  { route: '/review', heading: 'Revisión financiera' },
  { route: '/goals', heading: 'Objetivos' },
  { route: '/assistant', heading: 'Asistente' },
  { route: '/settings', heading: 'Configuración' },
] as const;
const auditedViewports = [320, 375, 390, 768, 1024, 1440] as const;


function syntheticOfx(currencyCode = 'EUR'): Buffer {
  return Buffer.from([
    'OFXHEADER:100',
    'DATA:OFXSGML',
    'VERSION:102',
    'SECURITY:NONE',
    'CHARSET:1252',
    '',
    '<OFX>',
    '<BANKMSGSRSV1>',
    '<STMTTRNRS>',
    '<STMTRS>',
    '<CURDEF>' + currencyCode,
    '<BANKACCTFROM><BANKID>1234<BRANCHID>01<ACCTID>synthetic-account</BANKACCTFROM>',
    '<BANKTRANLIST>',
    '<STMTTRN>',
    '<DTPOSTED>20261012',
    '<TRNAMT>-12.34',
    '<FITID>synthetic-fitid-001',
    '<NAME>Compra sintetica',
    '<MEMO>Prueba local OFX',
    '</STMTTRN>',
    '</BANKTRANLIST>',
    '</STMTRS>',
    '</STMTTRNRS>',
    '</BANKMSGSRSV1>',
    '</OFX>',
  ].join('\r\n'));
}

test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

test('dashboard loads synthetic finance figures and supports period changes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const browserErrors: string[] = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeVisible();
  const dashboardHeading = page.getByRole('heading', { name: 'Balance del periodo' });
  try {
    await expect(dashboardHeading).toBeVisible();
  } catch {
    const body = (await page.locator('body').innerText()).slice(0, 2_000);
    throw new Error('Dashboard did not reach its loaded state. Visible UI: ' + body + '; browser errors: ' + browserErrors.join(' | '));
  }
  await expect(page.getByRole('heading', { name: 'Gastos por categoría' }).first()).toBeVisible();
  await expect(page.locator('.stat-card').filter({ hasText: 'Ingresos clasificados en el periodo' }).getByText(/4250,00/)).toBeVisible();
  await page.getByRole('button', { name: 'Año' }).click();
  await expect(page.locator('input[type="number"]')).toBeVisible();
  await page.getByRole('button', { name: 'Mes' }).click();
  await expect(page.locator('input[type="month"]')).toBeVisible();
});


test('guided setup configures scope, analysis currency and history without changing synthetic Actual movements', async ({ page, request }) => {
  await request.put(fixtureApi + '/api/v1/preferences/app', {
    data: { theme: 'system', locale: 'es-ES', setupCompleted: false, analysisHistoryMonths: 12 },
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Prepara tu análisis financiero' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tu presupuesto de Actual' })).toBeVisible();
  await expect(page.getByText('Presupuesto sintético', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Continuar' }).click();

  await expect(page.getByRole('heading', { name: 'Elige las cuentas que participan' })).toBeVisible();
  await page.getByRole('radio', { name: 'Seleccionar cuentas' }).check();
  await page.getByRole('checkbox', { name: /Cuenta sintética secundaria/ }).check();
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();

  await expect(page.getByRole('heading', { name: 'Elige la divisa del análisis' })).toBeVisible();
  await page.getByLabel(/Divisa para el análisis/).fill('GBP');
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();

  await expect(page.getByRole('heading', { name: 'Define el periodo que quieres analizar' })).toBeVisible();
  await page.getByLabel('Historial que quieres analizar').selectOption('6');
  await expect(page.getByText('1 de 2 abiertas')).toBeVisible();
  await expect(page.getByText('Cobertura histórica')).toBeVisible();
  await expect(page.getByText('En curso', { exact: true })).toBeVisible();
  await expect(page.getByText('No verificada', { exact: true })).toBeVisible();
  await expect(page.getByText(/no prueban que todos los días/)).toBeVisible();
  await page.getByRole('button', { name: 'Guardar configuración' }).click();

  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.appPreferences).toMatchObject({ setupCompleted: true, analysisHistoryMonths: 6 });
  expect(state.accountScope).toEqual({ mode: 'selected', accountIds: ['synthetic-account-2'] });
  expect(state.currencyPreferences.displayCurrency).toBe('GBP');
  expect(state.transactionWrites).toBe(0);
  expect(state.categoryWrites).toBe(0);
  expect(state.commitCount).toBe(0);

  await page.getByRole('link', { name: 'Configuración' }).click();
  await page.getByRole('button', { name: 'Revisar configuración inicial' }).click();
  await expect(page.getByRole('heading', { name: 'Tu presupuesto de Actual' })).toBeVisible();
  await page.getByRole('button', { name: 'Volver a Configuración' }).click();
  await expect(page.getByRole('heading', { name: 'Centro de configuración' })).toBeVisible();
});

test('financial intelligence exposes evidence and persists review state without local AI', async ({ page }) => {
  await page.goto('/intelligence');
  await expect(page.getByRole('heading', { name: 'Centro de inteligencia financiera' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sección no encontrada' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar' })).toBeVisible();
  await expect(page.getByText(/Fuente: finance-core\.normalizeTransactions/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Explicar con IA local' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Marcar útil' }).click();
  await expect(page.locator('.form-alert.success')).toContainText('Hallazgo marcado como útil.');
  await page.getByLabel('Estado de revisión').selectOption('reviewed');
  await expect(page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar' })).toBeVisible();
  await expect(page.getByText('Útil confirmado', { exact: true })).toBeVisible();
});

test('financial intelligence handles empty and API error states', async ({ page }) => {
  let mode: 'empty' | 'error' = 'empty';
  await page.route('**/api/v1/intelligence/findings*', async (route) => {
    if (mode === 'empty') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            schemaVersion: 1, findings: [], warnings: [], period: { startDate: '2026-10-01', endDate: '2026-10-29' },
            accountScope: { label: 'Todas las cuentas abiertas' }, currency: 'EUR',
            calculatedAt: new Date().toISOString(), aiEnabled: false,
            qualityMetrics: { feedbackCount: 0, usefulCount: 0, dismissedCount: 0, dismissalRatePercent: null, note: 'Métrica sintética.' },
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'UPSTREAM_ERROR', message: 'Error sintético de API' } }),
    });
  });
  await page.goto('/intelligence');
  await expect(page.getByRole('heading', { name: 'Sin hallazgos para este periodo' })).toBeVisible();
  await page.getByLabel('Desde').fill('2026-09-01');
  await page.getByLabel('Hasta').fill('2026-09-30');
  await expect(page.getByLabel('Desde')).toHaveValue('2026-09-01');
  await expect(page.getByLabel('Hasta')).toHaveValue('2026-09-30');
  mode = 'error';
  await page.goto('/intelligence');
  await expect(page.getByText('No se ha podido cargar la inteligencia financiera')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Error sintético de API');
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
});

test('guided periodic review can be generated, postponed, regenerated and navigated without financial writes', async ({ page, request }) => {
  await page.goto('/review');
  await expect(page.getByRole('heading', { name: 'Revisión financiera periódica' })).toBeVisible();
  await page.getByRole('button', { name: 'Iniciar revisión' }).click();
  await expect(page.getByRole('heading', { name: 'Qué conviene revisar' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar' })).toBeVisible();
  await expect(page.getByText('Periodo comparable:').first()).toBeVisible();

  await page.getByRole('button', { name: 'Aplazar 7 días' }).click();
  await expect(page.locator('.form-alert.success')).toContainText('Punto aplazado durante siete días.');
  await expect(page.getByText(/Aplazado hasta/)).toBeVisible();

  await page.getByRole('button', { name: 'Volver a generar' }).click();
  await expect(page.getByText(/Aplazado hasta/)).toBeVisible();
  await page.getByRole('button', { name: 'Abrir detalle' }).click();
  await expect(page).toHaveURL('/movements');
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL('/review');
  await expect(page.getByRole('heading', { name: 'Revisiones anteriores' })).toBeVisible();
  await page.getByRole('button', { name: 'Iniciar revisión' }).click();
  await expect(page.getByText(/Aplazado hasta/)).toBeVisible();

  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.categoryWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});

test('reports show current and previous period context', async ({ page }) => {
  await page.goto('/reports');
  await expect(page.getByRole('heading', { name: 'Informes del periodo' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Periodo actual y anterior' })).toBeVisible();
  await expect(page.getByText(/Anterior:/).first()).toBeVisible();
  await expect(page.locator('.comparison-row')).toHaveCount(3);
});

test('movement search, pagination and section navigation preserve filters', async ({ page }) => {
  await page.goto('/movements');
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();
  await expect(page.getByText('Página 1 de 2')).toBeVisible();
  await page.getByRole('button', { name: 'Siguiente' }).click();
  await expect(page.getByText('Página 2 de 2')).toBeVisible();
  await page.getByRole('button', { name: 'Anterior' }).click();
  await page.getByLabel('Buscar').fill('Supermercado sintético');
  await expect(page.getByText('Supermercado sintético')).toBeVisible();
  await expect(page.getByText('Ingreso sintético')).toHaveCount(0);
  const navigation = page.getByRole('navigation', { name: 'Secciones de la aplicación' });
  await navigation.getByRole('link', { name: 'Resumen', exact: true }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeVisible();
  await navigation.getByRole('link', { name: 'Movimientos', exact: true }).click();
  await expect(page).toHaveURL('/movements');
  await expect(page.getByLabel('Buscar')).toHaveValue('Supermercado sintético');
  await expect(page.getByText('Supermercado sintético')).toBeVisible();
  await expect(page.getByText('Ingreso sintético')).toHaveCount(0);
});

test('CSV import requires preview and explicit confirmation; errors preserve entered data', async ({ page, request }) => {
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar CSV' }).click();
  await page.getByLabel('Archivo CSV').setInputFiles({
    name: 'extracto-sintetico.csv', mimeType: 'text/csv',
    buffer: Buffer.from('date;description;amount\n2026-10-12;Movimiento sintético de prueba;12,50\n'),
  });
  await expect(page.getByText(/1 filas detectadas/)).toBeVisible();
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.locator('.csv-controls-top').getByLabel('Formato de fecha').selectOption('iso');
  await page.locator('.csv-controls-top').getByLabel('Separador decimal').selectOption(',');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('cell', { name: 'Movimiento sintético de prueba' })).toBeVisible();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).commitCount).toBe(0);
  await request.post(fixtureApi + '/__test__/mode', { data: { failImportPreview: true } });
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('alert')).toContainText('previsualización sintética ha fallado');
  await expect(page.getByLabel('Archivo CSV')).toBeAttached();
  await expect(page.getByRole('button', { name: /Confirmar importación/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Confirmar importación/ })).toHaveCount(0);
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).commitCount).toBe(0);
  await request.post(fixtureApi + '/__test__/mode', { data: { failImportPreview: false } });
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await page.getByRole('button', { name: 'Confirmar importación (1)' }).click();
  await expect(page.locator('.movement-operation-notice')).toContainText('Importación confirmada por Actual');
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).commitCount).toBe(1);
});

test('OFX import parses locally, previews normalized records and commits only after confirmation', async ({ page, request }) => {
  await page.goto('/movements');
  await page.getByRole('button', { name: /Importar CSV/ }).click();
  await page.getByLabel('Archivo CSV u OFX').setInputFiles({
    name: 'extracto-sintetico.ofx',
    mimeType: 'application/x-ofx',
    buffer: syntheticOfx(),
  });

  const summary = page.getByRole('region', { name: 'Resumen de validación del extracto OFX' });
  await expect(summary).toContainText('OFX SGML 1.02');
  await expect(summary).toContainText('1 operaciones válidas');
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('cell', { name: 'Compra sintetica' })).toBeVisible();

  let state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.commitCount).toBe(0);
  expect(state.importPreviewCount).toBe(1);
  expect(state.lastImportPreview).toMatchObject({
    accountId: 'synthetic-account-1',
    sourceFormat: 'ofx',
    sourceCurrencyCode: 'EUR',
  });
  expect(state.lastImportPreview.records[0]).toMatchObject({
    date: '2026-10-12',
    amount: -1234,
    payee_name: 'Compra sintetica',
  });
  expect(state.lastImportPreview.records[0].imported_id).toMatch(/^personal-budget-ofx:[a-f\d]{16}$/);

  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.commitCount).toBe(0);

  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await page.getByRole('button', { name: 'Confirmar importación (1)' }).click();
  await expect(page.locator('.movement-operation-notice')).toContainText('Importación OFX confirmada por Actual');
  state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.commitCount).toBe(1);
  expect(state.lastImportCommit).toMatchObject({ accountId: 'synthetic-account-1', sourceFormat: 'ofx', sourceCurrencyCode: 'EUR' });
});

test('OFX currency mismatch disables preview and never calls the import API', async ({ page, request }) => {
  await page.goto('/movements');
  await page.getByRole('button', { name: /Importar CSV/ }).click();
  await page.getByLabel('Archivo CSV u OFX').setInputFiles({
    name: 'extracto-sintetico.ofx',
    mimeType: 'application/x-ofx',
    buffer: syntheticOfx('EUR'),
  });
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-2');

  await expect(page.locator('.ofx-import-summary').getByRole('alert')).toContainText('no coincide con la divisa de la cuenta destino');
  await expect(page.getByRole('button', { name: 'Validar y previsualizar' })).toBeDisabled();
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.importPreviewCount).toBe(0);
  expect(state.commitCount).toBe(0);
});

test('budgets load and an allocation write is visible after refresh', async ({ page, request }) => {
  await page.goto('/budgets');
  await expect(page.getByRole('heading', { name: 'Presupuestos por categoría' })).toBeVisible();
  await expect(page.getByText('Alimentación sintética')).toBeVisible();
  await page.getByRole('button', { name: 'Editar asignación' }).click();
  await page.getByLabel('Nueva asignación para Alimentación sintética').fill('600,00');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.budgetedMinor).toBe(60000);
  await expect(page.locator('.budget-explainer').getByText(/Los cambios confirmados se guardan en Actual Budget/)).toBeVisible();
  await expect(page.getByText(/Asignación actualizada en Actual Budget/)).toBeVisible();
});

test('category suggestions preview is read-only until confirmed; cancel is safe', async ({ page, request }) => {
  await page.goto('/planning');
  await expect(page.getByRole('heading', { name: 'Planificación', level: 2 })).toBeVisible();
  await expect(page.getByText('Cafetería sin categoría sintética')).toBeVisible();

  const category = page.getByLabel('Categoría').first();
  await category.selectOption('synthetic-restaurants');
  await expect(category).toHaveValue('synthetic-restaurants');
  await page.getByRole('button', { name: 'Previsualizar', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Confirmación de categorización' })).toBeVisible();
  await expect(category).toBeDisabled();

  let state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.categoryWrites).toBe(0);
  expect(state.lastPreviewChanges).toEqual([{ transactionId: 'synthetic-tx-3', categoryId: 'synthetic-restaurants' }]);

  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).categoryWrites).toBe(0);

  await page.getByRole('button', { name: 'Previsualizar', exact: true }).click();
  await page.getByRole('button', { name: 'Confirmar aplicación' }).click();
  await expect(page.locator('.planning-panel').getByRole('status')).toContainText('confirmación explícita');

  state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.categoryWrites).toBe(1);
  expect(state.lastCommittedChanges).toEqual([{ transactionId: 'synthetic-tx-3', categoryId: 'synthetic-restaurants' }]);
});
test('discarding a category suggestion never sends a write', async ({ page, request }) => {
  await page.goto('/planning');
  await expect(page.getByText('Cafetería sin categoría sintética')).toBeVisible();
  await page.getByRole('button', { name: 'Descartar' }).click();
  await expect(page.getByText('Cafetería sin categoría sintética')).toHaveCount(0);
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).categoryWrites).toBe(0);
});

test('Actual not configured is actionable and the financial UI works without Ollama', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/mode', { data: { readiness: 'not_configured' } });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Actual Budget aún no está conectado');
  await expect(page.getByRole('link', { name: 'Movimientos' })).toBeVisible();
  await request.post(fixtureApi + '/__test__/reset');
  await page.goto('/assistant');
  await expect(page.getByRole('heading', { name: 'Asistente financiero' })).toBeVisible();
  await expect(page.getByText('El asistente no está disponible')).toBeVisible();
});

test('controlled web research requires per-query consent and shows official source links', async ({ page }) => {
  let approvedPayload: Record<string, unknown> | null = null;
  await page.route('**/api/v1/assistant/web-search/status', async (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ enabled: true, provider: 'SearXNG', explicitConsentRequired: true, toolCallingRequired: true, maximumResults: 5 }),
  }));
  await page.route('**/api/v1/assistant/web-search', async (route) => {
    approvedPayload = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: {
        answer: 'La investigación se abstiene de ofrecer una conclusión categórica: al menos una afirmación no tiene evidencia documental literal verificable o existe una posible discrepancia sin resolver. Consulta las fuentes y fragmentos asociados. La coincidencia literal no demuestra que la fuente respalde la afirmación ni su aplicabilidad jurídica.',
        claimEvidence: {
          claims: [{
            id: 'claim-e2e-boe-publication',
            text: 'El BOE publica la disposición indicada [S1].',
            classification: 'unclassified',
            kind: 'unresolved',
            sourceRefs: [{
              id: 'S1', title: 'Disposición publicada en el BOE',
              url: 'https://www.boe.es/diario_boe/txt.php?id=BOE-A-2025-1',
              domain: 'www.boe.es', sourceKind: 'normativa', sourceAuthority: 'legislation',
              evidenceClass: 'informative_consolidation', publishedAt: '2025-03-01T00:00:00.000Z', modifiedAt: null,
              documentStatus: 'retrieved', documentType: 'boe_consolidated_legislation', temporalAssessment: 'not_marked_derogated_or_exhausted',
              temporalEvidence: { assessment: 'not_marked_derogated_or_exhausted', referenceDate: '2026-11-01', publicationDate: '2025-03-01', effectiveDate: '2025-04-01', derogationDate: null, annulmentDate: null, lastRegistryUpdate: '2026-10-30', derogated: false, annulled: false, exhausted: false, consolidationStatus: 'Finalizado', relatedNorms: [] }, historicalVersion: null,
              evidenceStatus: 'quote_not_provided', quote: null, locator: null, locatorVerified: false,
            }, {
              id: 'S2', title: 'Consulta de la Dirección General de Tributos',
              url: 'https://petete.tributos.hacienda.gob.es/consultas', domain: 'petete.tributos.hacienda.gob.es',
              sourceKind: 'criterio_administrativo', sourceAuthority: 'dgt_criteria',
              evidenceClass: 'dgt_doctrine', publishedAt: '2025-04-01T00:00:00.000Z', modifiedAt: null,
              documentStatus: 'unavailable', documentType: 'official_html', temporalAssessment: null,
              temporalEvidence: null, historicalVersion: null,
              evidenceStatus: 'document_not_retrieved', quote: null, locator: null, locatorVerified: false,
            }],
            unresolvedReferences: [], conflicts: [], primaryPublication: { status: 'cited_without_excerpt', sourceIds: ['S1'] },
            sourceComparison: { sourceIds: ['S1', 'S2'], dimensions: [
              { dimension: 'evidence_class', status: 'different', values: [
                { sourceId: 'S1', value: 'informative_consolidation' },
                { sourceId: 'S2', value: 'dgt_doctrine' },
              ], missingSourceIds: [] },
              { dimension: 'provider_published_at', status: 'different', values: [
                { sourceId: 'S1', value: '2025-03-01T00:00:00.000Z' },
                { sourceId: 'S2', value: '2025-04-01T00:00:00.000Z' },
              ], missingSourceIds: [] },
              { dimension: 'official_effective_date', status: 'incomplete', values: [
                { sourceId: 'S1', value: '2025-04-01' },
              ], missingSourceIds: ['S2'] },
            ], notAssessedDimensions: ['jurisdiction', 'legal_rank', 'subject_matter', 'case_applicability'] },
            reviewRequired: true,
          }],
          limitations: ['La asociación de fragmentos no demuestra soporte semántico y requiere revisión humana.'],
        },
        provider: 'SearXNG', searchedAt: '2026-11-01T12:00:00.000Z', mode: 'tax',
        taxContext: {
          jurisdiction: 'España', autonomousCommunity: 'Galicia', municipality: 'Santiago de Compostela',
          taxpayerType: 'individual', eventDate: '2025-06-15',
          matter: 'IRPF', taxYear: '2025', filingYear: '2026', referenceDate: '2026-11-01',
        },
        sourceCount: 2,
        sources: [{
          id: 'S1', title: 'Disposición publicada en el BOE', url: 'https://www.boe.es/diario_boe/txt.php?id=BOE-A-2025-1',
          domain: 'www.boe.es', institution: 'Boletín Oficial del Estado (BOE)', publishedAt: '2025-03-01T00:00:00.000Z', modifiedAt: null,
          snippet: 'Fragmento sintético de una disposición oficial.', sourceKind: 'normativa', sourceAuthority: 'legislation',
          document: {
            status: 'retrieved', documentType: 'boe_consolidated_legislation',
            retrievedAt: '2026-11-01T12:01:00.000Z', contentType: 'text/html',
            excerpt: 'Artículo 1. Texto oficial recuperado del BOE.',
            textLength: 1280,
            fetches: [],
            historical: null,
            temporal: {
              assessment: 'not_marked_derogated_or_exhausted', referenceDate: '2026-11-01',
              publicationDate: '2025-03-01', effectiveDate: '2025-04-01',
              derogationDate: null, annulmentDate: null, lastRegistryUpdate: '2026-10-30',
              derogated: false, annulled: false, exhausted: false,
              consolidationStatus: 'Finalizado', relatedNorms: ['BOE-A-2024-123 — MODIFICA'],
            },
            limitations: ['El texto consolidado del BOE es informativo y no acredita derogaciones tácitas.'],
          },
        }, {
          id: 'S2', title: 'Consulta de la Dirección General de Tributos', url: 'https://petete.tributos.hacienda.gob.es/consultas',
          domain: 'petete.tributos.hacienda.gob.es', institution: 'Dirección General de Tributos', publishedAt: '2025-04-01T00:00:00.000Z', modifiedAt: null,
          snippet: 'Resultado sintético de una consolidación informativa.',
          sourceKind: 'criterio_administrativo', sourceAuthority: 'dgt_criteria',
          document: {
            status: 'unavailable', documentType: 'official_html', retrievedAt: null, contentType: null,
            excerpt: '', textLength: 0, fetches: [], historical: null, temporal: null,
            limitations: ['Documento no recuperado en esta fixture.'],
          },
        }],
      } }),
    });
  });

  await page.goto('/assistant');
  await expect(page.getByRole('heading', { name: 'Asistente financiero' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Buscar y contrastar fuentes' })).toBeVisible();
  const form = page.locator('section[aria-labelledby="web-research-heading"]');
  await expect(form.getByRole('button', { name: 'Buscar y sintetizar fuentes' })).toBeDisabled();
  await form.getByLabel('Consulta exacta que se enviará').fill('BOE IRPF ejercicio 2025');
  await form.getByLabel('Tipo de investigación').selectOption('tax');
  await form.getByLabel('Jurisdicción principal (no se infiere)').fill('España');
  await form.getByLabel('Comunidad autónoma (opcional)').fill('Galicia');
  await form.getByLabel('Municipio (opcional)').fill('Santiago de Compostela');
  await form.getByLabel('Tipo de contribuyente (opcional)').selectOption('individual');
  await form.getByLabel('Impuesto o trámite').fill('IRPF');
  await form.getByLabel('Ejercicio fiscal').fill('2025');
  await form.getByLabel('Año de presentación').fill('2026');
  await form.getByLabel('Fecha de referencia para vigencia').fill('2026-11-01');
  await form.getByLabel('Fecha del hecho u operación (opcional)').fill('2025-06-15');
  await form.getByRole('checkbox', { name: /Autorizo enviar esta consulta a SearXNG y permitir la recuperación de documentos oficiales enlazados por el servidor/ }).check();
  await form.getByRole('button', { name: 'Buscar y sintetizar fuentes' }).click();

  await expect(form.getByText('La investigación se abstiene de ofrecer una conclusión categórica: al menos una afirmación no tiene evidencia documental literal verificable o existe una posible discrepancia sin resolver. Consulta las fuentes y fragmentos asociados. La coincidencia literal no demuestra que la fuente respalde la afirmación ni su aplicabilidad jurídica.')).toBeVisible();
  await expect(form.getByRole('heading', { name: 'Afirmaciones y referencias asociadas' })).toBeVisible();
  await expect(form.getByText(/Clasificación propuesta por el modelo: Sin clasificar/)).toBeVisible();
  await expect(form.getByText(/La cita no tiene un fragmento verificado de la publicación original/)).toBeVisible();
  await expect(form.getByText(/Comparación descriptiva de metadatos entre S1, S2/)).toBeVisible();
  await expect(form.getByText(/Clase de fuente: diferencias de metadatos detectadas/)).toBeVisible();
  await expect(form.getByText(/Naturaleza declarada de la fuente: Consolidación informativa/)).toBeVisible();
  await expect(form.getByText(/Fecha de publicación indicada por el buscador: diferencias de metadatos detectadas/)).toBeVisible();
  await expect(form.getByText(/Fecha de entrada en vigor en metadatos oficiales BOE: comparación incompleta: hay datos ausentes/)).toBeVisible();
  await expect(form.getByText(/No evaluados automáticamente: jurisdicción, rango normativo, materia y aplicabilidad al supuesto/)).toBeVisible();
  await expect(form.getByRole('link', { name: '[S1] Disposición publicada en el BOE · www.boe.es · Publicación normativa' })).toBeVisible();
  await expect(form.getByRole('link', { name: '[S2] Consulta de la Dirección General de Tributos · petete.tributos.hacienda.gob.es · Doctrina DGT' })).toBeVisible();
  await expect(form.getByText(/no se proporcionó un fragmento literal/)).toBeVisible();
  await expect(form.getByText('Texto oficial recuperado', { exact: true })).toBeVisible();
  await expect(form.getByText('Artículo 1. Texto oficial recuperado del BOE.')).toBeVisible();
  await expect(form.getByText(/Comunidad: Galicia · Municipio: Santiago de Compostela · Tipo: Persona física/)).toBeVisible();
  await expect(form.getByText('Sin marca BOE de derogación/anulación/agotamiento en la ficha consultada', { exact: true })).toBeVisible();
  await expect(form.getByRole('link', { name: 'https://www.boe.es/diario_boe/txt.php?id=BOE-A-2025-1' })).toHaveAttribute('rel', 'noopener noreferrer');
  expect(approvedPayload).toMatchObject({
    consent: true, query: 'BOE IRPF ejercicio 2025', mode: 'tax',
    jurisdiction: 'España', autonomousCommunity: 'Galicia', municipality: 'Santiago de Compostela',
    taxpayerType: 'individual', eventDate: '2025-06-15',
    matter: 'IRPF', taxYear: '2025', filingYear: '2026', referenceDate: '2026-11-01',
  });
  expect(JSON.stringify(approvedPayload)).not.toContain('synthetic-account');
  expect(JSON.stringify(approvedPayload)).not.toContain('Supermercado sintético');
  await expect(form.getByRole('checkbox', { name: /Autorizo enviar esta consulta a SearXNG y permitir la recuperación de documentos oficiales enlazados por el servidor/ })).not.toBeChecked();
  await expect(form.getByRole('button', { name: 'Buscar y sintetizar fuentes' })).toBeDisabled();
});

test('global account scope persists and narrows the movements view', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeVisible();
  await page.getByLabel('Seleccionar cuentas').check();
  const chooser = page.getByRole('group', { name: 'Cuentas seleccionadas para análisis' });
  await chooser.getByRole('checkbox', { name: 'Cuenta sintética secundaria' }).check();
  await page.getByRole('button', { name: 'Guardar ámbito' }).click();
  await expect(page.getByText(/Cuentas seleccionadas: Cuenta sintética secundaria/)).toBeVisible();
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.accountScope).toEqual({ mode: 'selected', accountIds: ['synthetic-account-2'] });
  await page.getByRole('link', { name: 'Movimientos', exact: true }).click();
  await expect(page.getByText('Ingreso sintético')).toBeVisible();
  await expect(page.getByText('Supermercado sintético')).toHaveCount(0);
});

test('analysis currency preference persists and is applied to dashboard display', async ({ page, request }) => {
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Divisa de análisis y conversiones' })).toBeVisible();
  const currencyInput = page.getByLabel('Divisa de análisis (código ISO de 3 letras)');
  await currencyInput.fill('GBP');
  const saveCurrencyPreferences = page.locator('.currency-settings').getByRole('button', { name: 'Guardar preferencias', exact: true });
  await expect(saveCurrencyPreferences).toBeVisible();
  await saveCurrencyPreferences.click();
  await expect(page.locator('.currency-settings').getByRole('status')).toContainText('Preferencias monetarias guardadas localmente.');
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.currencyPreferences.displayCurrency).toBe('GBP');
  await page.goto('/');
  await expect(page.locator('.stat-card').filter({ hasText: 'Ingresos clasificados en el periodo' }).getByText(/GBP/)).toBeVisible();
});

test('desktop, tablet and mobile viewports avoid page-level horizontal overflow', async ({ page }) => {
  for (const width of [1440, 900, 390, 375]) {
    await page.setViewportSize({ width, height: 850 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
    const dimensions = await page.evaluate(() => ({
      viewport: window.innerWidth,
      page: document.documentElement.scrollWidth,
      offenders: [...document.querySelectorAll('*')].map((element) => {
        const rect = element.getBoundingClientRect();
        const html = element;
        return {
          tag: html.tagName.toLowerCase(),
          className: typeof html.className === 'string' ? html.className.slice(0, 100) : '',
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          scrollWidth: html.scrollWidth,
        };
      }).filter((entry) => entry.right > window.innerWidth + 1 && entry.width > 0)
        .sort((a, b) => b.right - a.right).slice(0, 10),
    }));
    expect(dimensions.page, 'page horizontal overflow at viewport ' + width + ': ' + JSON.stringify(dimensions.offenders)).toBeLessThanOrEqual(dimensions.viewport + 1);
  }
});

test('skip navigation, route focus and horizontal navigation stay keyboard accessible', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 812 });
  await page.goto('/');

  const skipLink = page.getByRole('link', { name: 'Saltar al contenido principal' });
  await page.keyboard.press('Tab');
  await expect(skipLink).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();

  await page.getByRole('navigation', { name: 'Secciones de la aplicación' })
    .getByRole('link', { name: 'Movimientos', exact: true }).click();
  await expect(page).toHaveURL('/movements');
  await expect(page.getByRole('heading', { name: 'Movimientos', level: 1 })).toBeFocused();

  await page.goto('/settings');
  const navigation = page.getByRole('navigation', { name: 'Secciones de la aplicación' });
  const activeLink = navigation.locator('[aria-current="page"]');
  const position = await activeLink.evaluate((link) => {
    const nav = link.closest('.nav-list');
    if (!nav) throw new Error('Navigation container is missing');
    const navRect = nav.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    return { navLeft: navRect.left, navRight: navRect.right, linkLeft: linkRect.left, linkRight: linkRect.right };
  });
  expect(position.linkLeft).toBeGreaterThanOrEqual(position.navLeft - 1);
  expect(position.linkRight).toBeLessThanOrEqual(position.navRight + 1);
});

test('route changes keep the destination heading visible when navigation begins from a scrolled page', async ({ page }) => {
  for (const width of [320, 768, 1440] as const) {
    await page.setViewportSize({ width, height: 600 });

    for (const theme of ['dark', 'light'] as const) {
      await page.goto('/goals');
      await page.evaluate((selectedTheme) => {
        document.documentElement.dataset.theme = selectedTheme;
        // Provide a long synthetic document so the regression starts below the navigation.
        document.body.style.minHeight = '200vh';
      }, theme);

      const navigation = page.getByRole('navigation', { name: 'Secciones de la aplicación' });
      const movementsLink = navigation.getByRole('link', { name: 'Movimientos', exact: true });
      await movementsLink.focus();
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

      await page.keyboard.press('Enter');
      const heading = page.getByRole('heading', { name: 'Movimientos', level: 1 });
      await expect(heading).toBeFocused();
      const visibility = await heading.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          top: rect.top,
          bottom: rect.bottom,
          viewportHeight: window.innerHeight,
          focusVisible: element.matches(':focus-visible'),
          outlineWidth: Number.parseFloat(style.outlineWidth),
          outlineStyle: style.outlineStyle,
        };
      });
      expect(visibility.top, 'Focused route heading is above the viewport at ' + width + 'px / ' + theme).toBeGreaterThanOrEqual(0);
      expect(visibility.bottom, 'Focused route heading is below the viewport at ' + width + 'px / ' + theme).toBeLessThanOrEqual(visibility.viewportHeight);
      expect(visibility.focusVisible).toBe(true);
      expect(visibility.outlineStyle).toBe('solid');
      expect(visibility.outlineWidth).toBeGreaterThanOrEqual(2);
    }
  }
});

test('keyboard focus indicators remain visible and meet 3:1 contrast in both themes', async ({ page }) => {
  await page.goto('/');
  const currentNavigationLink = page.locator('.nav-list [aria-current="page"]');
  let focused = false;
  for (let attempt = 0; attempt < 16; attempt += 1) {
    focused = await currentNavigationLink.evaluate((element) => document.activeElement === element);
    if (focused) break;
    await page.keyboard.press('Tab');
  }
  await expect(currentNavigationLink).toBeFocused();

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((selectedTheme) => {
      document.documentElement.dataset.theme = selectedTheme;
    }, theme);
    const focusMetrics = await currentNavigationLink.evaluate((element) => {
      type RGBA = { r: number; g: number; b: number; a: number };
      const parseColor = (value: string): RGBA | null => {
        const channels = value.match(/[\d.]+/g)?.map(Number);
        if (!channels || channels.length < 3) return null;
        return {
          r: channels[0] ?? 0,
          g: channels[1] ?? 0,
          b: channels[2] ?? 0,
          a: channels.length >= 4 ? channels[3] ?? 1 : 1,
        };
      };
      const composite = (foreground: RGBA, background: RGBA): RGBA => {
        const alpha = foreground.a + background.a * (1 - foreground.a);
        if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
        return {
          r: (foreground.r * foreground.a + background.r * background.a * (1 - foreground.a)) / alpha,
          g: (foreground.g * foreground.a + background.g * background.a * (1 - foreground.a)) / alpha,
          b: (foreground.b * foreground.a + background.b * background.a * (1 - foreground.a)) / alpha,
          a: alpha,
        };
      };
      const luminance = (color: RGBA): number => {
        const channel = (value: number) => {
          const srgb = value / 255;
          return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
      };
      const outline = getComputedStyle(element);
      const outlineColor = parseColor(outline.outlineColor);
      const ancestors: Element[] = [];
      let current: Element | null = element.parentElement;
      while (current) {
        ancestors.push(current);
        current = current.parentElement;
      }
      let adjacent = parseColor(getComputedStyle(document.documentElement).backgroundColor)
        ?? { r: 255, g: 255, b: 255, a: 1 };
      for (const ancestor of ancestors.reverse()) {
        const background = parseColor(getComputedStyle(ancestor).backgroundColor);
        if (background) adjacent = composite(background, adjacent);
      }
      const ratio = (a: RGBA, b: RGBA) => {
        const first = luminance(a);
        const second = luminance(b);
        return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
      };
      return {
        focusVisible: element.matches(':focus-visible'),
        outlineWidth: Number.parseFloat(outline.outlineWidth),
        outlineStyle: outline.outlineStyle,
        contrast: outlineColor ? ratio(outlineColor, adjacent) : 0,
      };
    });
    expect(focusMetrics.focusVisible, 'Keyboard focus style missing in ' + theme + ' theme').toBe(true);
    expect(focusMetrics.outlineStyle).toBe('solid');
    expect(focusMetrics.outlineWidth).toBeGreaterThanOrEqual(2);
    expect(focusMetrics.contrast, 'Focus indicator contrast in ' + theme + ' theme').toBeGreaterThanOrEqual(3);
  }
});

test('movement sorting exposes its direction through table semantics and a decorative SVG', async ({ page }) => {
  await page.goto('/movements');
  const dateColumn = page.getByRole('columnheader', { name: 'Fecha', exact: true });
  await expect(dateColumn).toHaveAttribute('aria-sort', 'descending');
  await dateColumn.getByRole('button', { name: 'Fecha', exact: true }).click();
  await expect(dateColumn).toHaveAttribute('aria-sort', 'ascending');
  await expect(dateColumn.locator('svg.sort-indicator[aria-hidden="true"]')).toBeVisible();
});

test('movement, budget and planning tables expose named keyboard-scroll regions', async ({ page }) => {
  await page.goto('/movements');
  const movementRegion = page.getByRole('region', { name: /Movimientos paginados/ });
  await expect(movementRegion).toBeVisible();
  await movementRegion.focus();
  await expect(movementRegion).toBeFocused();

  await page.goto('/budgets');
  const budgetRegion = page.getByRole('region', {
    name: 'Presupuestos por categoría; desplázate horizontalmente para ver todas las columnas',
    exact: true,
  });
  await expect(budgetRegion).toBeVisible();
  await budgetRegion.focus();
  await expect(budgetRegion).toBeFocused();

  await page.route('**/api/v1/forecasts/simulate', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data: {
      isEstimate: true,
      currency: 'EUR',
      horizonMonths: 6,
      history: { startDate: '2026-05-01', endDate: '2026-10-31', monthsWithData: 6, transactionCount: 30 },
      baselineMonthlyIncomeMinor: 250000,
      recurringExpenseMonthlyMinor: 50000,
      extraordinaryExpenseMonthlyMinor: 140000,
      projectedMonthlyIncomeMinor: 250000,
      projectedMonthlyExpenseMinor: 190000,
      projectedMonthlySavingsMinor: 60000,
      projectedSavingsMinor: 360000,
      monthlyProjection: [{ month: '2026-12', incomeMinor: 250000, expenseMinor: 190000, savingsMinor: 60000 }],
      assumptions: ['Proyección sintética para E2E.'],
      warnings: [],
    } }),
  }));

  await page.goto('/planning');
  const forecastPanel = page.locator('article.planning-panel')
    .filter({ has: page.getByRole('heading', { name: 'Simulación presupuestaria explicable' }) });
  await forecastPanel.getByRole('button', { name: 'Simular escenario' }).click();
  const projectionRegion = page.getByRole('region', {
    name: 'Proyección mensual de ingresos, gastos y ahorro',
    exact: true,
  });
  await expect(projectionRegion).toBeVisible();
  await projectionRegion.focus();
  await expect(projectionRegion).toBeFocused();
});

test('reduced motion preserves state while removing non-essential movement', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const motion = await page.locator('.nav-item').first().evaluate((element) => ({
    preferenceHonored: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    transitionMilliseconds: getComputedStyle(element).transitionDuration.split(',').map((value) => Number.parseFloat(value) * 1000),
    scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
  }));
  expect(motion.preferenceHonored).toBe(true);
  expect(motion.transitionMilliseconds.every((duration) => duration <= 0.1)).toBe(true);
  expect(motion.scrollBehavior).toBe('auto');

  await page.evaluate(() => {
    const button = document.createElement('button');
    button.id = 'reduced-motion-action-probe';
    button.type = 'button';
    button.className = 'button primary';
    button.textContent = 'Acción sintética';
    const container = document.querySelector<HTMLElement>('.main-content');
    if (!container) throw new Error('Main content container is missing');
    container.append(button);
  });
  const action = page.locator('#reduced-motion-action-probe');
  await action.hover();
  const hoverBackground = await action.evaluate((element) => getComputedStyle(element).backgroundColor);
  await page.mouse.down();
  const activeState = await action.evaluate((element) => ({
    active: element.matches(':active'),
    transform: getComputedStyle(element).transform,
    background: getComputedStyle(element).backgroundColor,
  }));
  await page.mouse.up();

  expect(activeState.active).toBe(true);
  expect(activeState.transform).toBe('none');
  expect(activeState.background).toBe(hoverBackground);
  await action.evaluate((element) => element.remove());
});

test('visible form controls have programmatic labels across core sections', async ({ page }) => {
  for (const route of auditedSections.map((section) => section.route)) {
    await page.goto(route);
    await expect(page.getByRole('main')).toBeVisible();
    const unlabeled = await page.locator('input:not([type="hidden"]), select, textarea').evaluateAll((elements) => {
      const textForId = (id: string) => document.getElementById(id)?.textContent?.trim() ?? '';
      return elements
        .filter((element) => element instanceof HTMLElement && element.getClientRects().length > 0)
        .filter((element) => {
          const ariaLabel = element.getAttribute('aria-label')?.trim() ?? '';
          const labelledBy = (element.getAttribute('aria-labelledby') ?? '')
            .split(/\s+/).filter(Boolean).some((id) => textForId(id).length > 0);
          const labels = 'labels' in element
            ? Array.from((element as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).labels ?? [])
                .some((label) => label.textContent?.trim())
            : false;
          return !ariaLabel && !labelledBy && !labels;
        })
        .map((element) => ({
          tag: element.tagName.toLowerCase(),
          type: element.getAttribute('type'),
          id: element.id,
          name: element.getAttribute('name'),
          placeholder: element.getAttribute('placeholder'),
        }));
    });
    expect(unlabeled, 'Unlabeled visible controls at ' + route).toEqual([]);
  }
});

test('key financial text meets WCAG AA contrast in both themes across all sections', async ({ page }) => {
  for (const section of auditedSections) {
    await page.goto(section.route);
    await expect(page.getByRole('heading', { name: section.heading, level: 1 })).toBeVisible();

    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate((selectedTheme) => {
        document.documentElement.dataset.theme = selectedTheme;
      }, theme);

      const lowContrast = await page.evaluate(() => {
        type RGBA = { r: number; g: number; b: number; a: number };
        const parseColor = (value: string): RGBA | null => {
          const channels = value.match(/[\d.]+/g)?.map(Number);
          if (!channels || channels.length < 3) return null;
          return {
            r: channels[0] ?? 0,
            g: channels[1] ?? 0,
            b: channels[2] ?? 0,
            a: channels.length >= 4 ? channels[3] ?? 1 : 1,
          };
        };
        const composite = (foreground: RGBA, background: RGBA): RGBA => {
          const alpha = foreground.a + background.a * (1 - foreground.a);
          if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
          return {
            r: (foreground.r * foreground.a + background.r * background.a * (1 - foreground.a)) / alpha,
            g: (foreground.g * foreground.a + background.g * background.a * (1 - foreground.a)) / alpha,
            b: (foreground.b * foreground.a + background.b * background.a * (1 - foreground.a)) / alpha,
            a: alpha,
          };
        };
        const luminance = (color: RGBA): number => {
          const channel = (value: number) => {
            const srgb = value / 255;
            return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
        };
        const contrastRatio = (foreground: RGBA, background: RGBA): number => {
          const a = luminance(foreground);
          const b = luminance(background);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        };
        const selectors = [
          '.page-header h1', '.page-subtitle', '.section-heading h2',
          '.stat-card > p', '.stat-card > strong', '.stat-card > span',
          '.field-label', '.transactions-table th', '.transactions-table td',
          '.budget-table th', '.budget-table td', '.trend-table th', '.trend-table td',
        ];
        return selectors.flatMap((selector) => [...document.querySelectorAll(selector)]
          .filter((element) => element.getClientRects().length > 0 && (element.textContent ?? '').trim().length > 0)
          .map((element) => {
            const style = getComputedStyle(element);
            const foregroundColor = parseColor(style.color);
            const ancestors: Element[] = [];
            let current: Element | null = element;
            while (current) {
              ancestors.push(current);
              current = current.parentElement;
            }
            let background: RGBA = { r: 255, g: 255, b: 255, a: 1 };
            for (let index = ancestors.length - 1; index >= 0; index -= 1) {
              const layer = parseColor(getComputedStyle(ancestors[index]!).backgroundColor);
              if (layer) background = composite(layer, background);
            }
            const foreground = foregroundColor ? composite(foregroundColor, background) : null;
            const fontSize = Number.parseFloat(style.fontSize) || 16;
            const fontWeight = Number.parseInt(style.fontWeight, 10) || 400;
            const threshold = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700) ? 3 : 4.5;
            const contrast = foreground ? contrastRatio(foreground, background) : 0;
            return {
              selector,
              text: (element.textContent ?? '').trim().slice(0, 60),
              contrast: Number(contrast.toFixed(2)),
              threshold,
            };
          })
          .filter((sample) => sample.contrast + 0.01 < sample.threshold));
      });

      expect(lowContrast, 'Contrast failures in ' + theme + ' theme at ' + section.route + ': ' + JSON.stringify(lowContrast)).toEqual([]);
    }
  }
});

test('all twelve sections reflow in both themes at six desktop, tablet and mobile widths', async ({ page }) => {
  for (const section of auditedSections) {
    await page.goto(section.route);
    await expect(page.getByRole('heading', { name: section.heading, level: 1 })).toBeVisible();

    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate((selectedTheme) => {
        document.documentElement.dataset.theme = selectedTheme;
      }, theme);

      for (const width of auditedViewports) {
        await page.setViewportSize({ width, height: 900 });
        const dimensions = await page.evaluate(() => ({
          viewport: window.innerWidth,
          document: document.documentElement.scrollWidth,
          offenders: [...document.querySelectorAll('*')].map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              tag: element.tagName.toLowerCase(),
              className: typeof element.className === 'string' ? element.className.slice(0, 80) : '',
              left: Math.round(rect.left),
              right: Math.round(rect.right),
              width: Math.round(rect.width),
              scrollWidth: element.scrollWidth,
            };
          }).filter((element) => element.right > window.innerWidth + 1 && element.width > 0)
            .sort((a, b) => b.right - a.right).slice(0, 8),
        }));
        expect(
          dimensions.document,
          'Page overflow at ' + section.route + ' / ' + theme + ' / ' + width + 'px: ' + JSON.stringify(dimensions.offenders),
        ).toBeLessThanOrEqual(dimensions.viewport + 1);
      }
    }
  }
});

test('primary action targets meet the 44px design target across all sections and mobile widths in both themes', async ({ page }) => {
  for (const section of auditedSections) {
    await page.goto(section.route);
    await expect(page.getByRole('heading', { name: section.heading, level: 1 })).toBeVisible();

    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate((selectedTheme) => {
        document.documentElement.dataset.theme = selectedTheme;
      }, theme);

      for (const width of [320, 375, 390] as const) {
        await page.setViewportSize({ width, height: 812 });
        const undersized = await page.locator('.button, .nav-item, .mode-button, .pagination button')
          .evaluateAll((elements) => elements
            .filter((element) => element.getClientRects().length > 0)
            .map((element) => ({
              selector: element.className.toString(),
              label: (element.textContent ?? '').trim().slice(0, 40),
              width: Math.round(element.getBoundingClientRect().width),
              height: Math.round(element.getBoundingClientRect().height),
            }))
            .filter((element) => element.height < 44 || element.width < 44));
        expect(
          undersized,
          'Action targets below 44px at ' + section.route + ' / ' + theme + ' / ' + width + 'px: ' + JSON.stringify(undersized),
        ).toEqual([]);
      }
    }
  }
});

test('goal projection keeps financial values readable in its keyboard-scroll region', async ({ page }) => {
  await page.route((url) => url.pathname === '/api/v1/planning', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data: {
      asOfDate: '2026-11-15',
      month: '2026-11',
      currency: 'EUR',
      accountScope: { label: 'Todas las cuentas abiertas', accountIds: [] },
      history: {
        startDate: '2025-11-15',
        endDate: '2026-11-15',
        monthlyIncomeMinor: 250000,
        monthlyExpenseMinor: 175000,
        emptyMonths: 0,
        assumptions: ['Historial sintético para E2E.'],
        warnings: [],
      },
      goals: [{
        id: 'synthetic-goal-1',
        name: 'Fondo de emergencia sintético',
        targetAmountMinor: 1000000,
        initialAmountMinor: 100000,
        monthlyContributionMinor: 25000,
        targetDate: '2026-12-31',
        monthlyIncomeMinor: 250000,
        monthlyExpenseMinor: 175000,
        currency: 'EUR',
        scope: { mode: 'all', accountIds: [] },
        status: 'active',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
        scopeMatches: true,
        currencyMatches: true,
        projection: {
          isEstimate: true,
          currency: 'EUR',
          asOfDate: '2026-11-15',
          targetDate: '2026-12-31',
          targetAmountMinor: 1000000,
          initialAmountMinor: 100000,
          monthlyContributionMinor: 25000,
          requiredMonthlyContributionMinor: 75000,
          progressPercent: 10,
          projectedBalanceMinor: 125000,
          projectedProgressPercent: 12.5,
          maximumAchievableBalanceMinor: 150000,
          achievableUnderCashFlow: true,
          goalReachedInitially: false,
          estimatedCompletionDate: null,
          months: 1,
          monthlyProjection: [{
            month: '2026-12',
            incomeMinor: 250000,
            expenseMinor: 175000,
            commitmentIncomeMinor: 0,
            commitmentExpenseMinor: 5000,
            availableCashMinor: 75000,
            plannedContributionMinor: 25000,
            actualContributionMinor: 25000,
            projectedBalanceMinor: 125000,
          }],
          assumptions: ['Proyección determinista sintética.'],
          warnings: [],
        },
        planningWarnings: [],
      }],
      commitments: [],
      calendarItems: [],
      warnings: [],
      notes: [],
    } }),
  }));

  await page.goto('/goals');
  await expect(page.getByRole('heading', { name: 'Tus objetivos (1)' })).toBeVisible();
  await page.getByText('Ver evolución mensual y supuestos', { exact: true }).click();

  const projection = page.getByRole('region', {
    name: 'Proyección mensual de Fondo de emergencia sintético',
    exact: true,
  });
  await expect(projection).toBeVisible();
  const typography = await projection.evaluate((region) => ({
    value: getComputedStyle(region.querySelector('tbody td')!).fontSize,
    heading: getComputedStyle(region.querySelector('thead th')!).fontSize,
  }));
  expect(Number.parseFloat(typography.value)).toBeGreaterThanOrEqual(12);
  expect(Number.parseFloat(typography.heading)).toBeGreaterThanOrEqual(11);
});

test('movement editor previews validated changes before writing to Actual', async ({ page, request }) => {
  await page.goto('/movements');
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();

  const edit = page.locator('[data-transaction-edit]').first();
  await edit.focus();
  await page.keyboard.press('Enter');

  const dialog = page.getByRole('dialog', { name: 'Revisar cambios' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Fecha', { exact: true })).toBeFocused();

  // The first and last controls wrap in both directions; Escape closes without writing.
  await dialog.getByRole('button', { name: 'Cerrar' }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Previsualizar cambios' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Cerrar' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).transactionWrites).toBe(0);

  // Re-open from the restored trigger and exercise the explicit preview/commit path.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Importe (unidades principales)').fill('-30,00');
  await dialog.getByRole('button', { name: 'Previsualizar cambios' }).click();
  await expect(dialog.getByText(/Previsualización — todavía sin guardar/)).toBeVisible();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).transactionWrites).toBe(0);
  await dialog.getByRole('button', { name: 'Confirmar y guardar' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.movement-operation-notice')).toContainText('Cambios validados y verificados en Actual Budget');
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(1);
  expect(state.lastTransactionUpdate).toMatchObject({
    transactionId: 'synthetic-tx-1',
    fields: ['amount'],
    changes: { amount: -3000 },
  });
});

test('editing a linked transfer verifies both legs and rejects reversing its direction', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await page.goto('/movements');
  const sourceRow = page.locator('.transactions-table tbody tr')
    .filter({ hasText: 'Transferencia sintética' })
    .filter({ has: page.locator('.amount-cell.expense') })
    .first();
  await expect(sourceRow).toBeVisible();
  await sourceRow.getByRole('button', { name: 'Editar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Revisar cambios' });
  await dialog.getByLabel('Importe (unidades principales)').fill('-60,00');
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const dateValue = yesterday.getFullYear() + '-' + String(yesterday.getMonth() + 1).padStart(2, '0') + '-' + String(yesterday.getDate()).padStart(2, '0');
  await dialog.getByRole('textbox', { name: 'Fecha' }).fill(dateValue);
  await dialog.getByRole('checkbox', { name: /Sincronizar también la fecha con la otra cuenta/ }).check();
  await dialog.getByRole('button', { name: 'Previsualizar cambios' }).click();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).transactionWrites).toBe(0);
  await dialog.getByRole('button', { name: 'Confirmar y guardar' }).click();
  await expect(page.locator('.movement-operation-notice')).toContainText('Transferencia actualizada y verificada');
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(2);
  expect(state.transferState.source).toMatchObject({ date: dateValue, amount: -6_000, transfer_id: 'synthetic-transfer-counterpart' });
  expect(state.transferState.counterpart).toMatchObject({ date: dateValue, amount: 6_000, transfer_id: 'synthetic-transfer-source' });
  expect(state.transferState.source.amount + state.transferState.counterpart.amount).toBe(0);

  await page.reload();
  const updatedSource = page.locator('.transactions-table tbody tr')
    .filter({ hasText: 'Transferencia sintética' })
    .filter({ has: page.locator('.amount-cell.expense') })
    .first();
  await updatedSource.getByRole('button', { name: 'Editar' }).click();
  const reverseDialog = page.getByRole('dialog', { name: 'Revisar cambios' });
  await reverseDialog.getByLabel('Importe (unidades principales)').fill('60,00');
  await reverseDialog.getByRole('button', { name: 'Previsualizar cambios' }).click();
  await expect(reverseDialog.getByRole('alert')).toContainText('No se puede invertir la dirección');
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).transactionWrites).toBe(2);
});

test('editing a linked transfer date keeps the other date unless explicitly synchronized', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await page.goto('/movements');
  const initialState = await (await request.get(fixtureApi + '/__test__/state')).json();
  const counterpartDate = initialState.transferState.counterpart.date;
  const sourceRow = page.locator('.transactions-table tbody tr')
    .filter({ hasText: 'Transferencia sintética' })
    .filter({ has: page.locator('.amount-cell.expense') })
    .first();
  await sourceRow.getByRole('button', { name: 'Editar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Revisar cambios' });
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const dateValue = yesterday.getFullYear() + '-' + String(yesterday.getMonth() + 1).padStart(2, '0') + '-' + String(yesterday.getDate()).padStart(2, '0');
  const syncDate = dialog.getByRole('checkbox', { name: /Sincronizar también la fecha con la otra cuenta/ });
  await expect(syncDate).not.toBeChecked();
  await dialog.getByRole('textbox', { name: 'Fecha' }).fill(dateValue);
  await expect(syncDate).toBeEnabled();
  await dialog.getByRole('button', { name: 'Previsualizar cambios' }).click();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).transactionWrites).toBe(0);
  await dialog.getByRole('button', { name: 'Confirmar y guardar' }).click();

  await expect(page.locator('.movement-operation-notice'))
    .toContainText('La fecha solo se ha cambiado en esta cuenta; la otra conserva su fecha.');
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(1);
  expect(state.transferState.source.date).toBe(dateValue);
  expect(state.transferState.counterpart.date).toBe(counterpartDate);
});

test('editing notes on a linked transfer synchronizes and verifies both legs', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await page.goto('/movements');
  const sourceRow = page.locator('.transactions-table tbody tr')
    .filter({ hasText: 'Transferencia sintética' })
    .filter({ has: page.locator('.amount-cell.expense') })
    .first();
  await expect(sourceRow).toBeVisible();
  await sourceRow.getByRole('button', { name: 'Editar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Revisar cambios' });
  await dialog.getByLabel('Notas').fill('Nota sincronizada');
  await dialog.getByRole('button', { name: 'Previsualizar cambios' }).click();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).transactionWrites).toBe(0);
  await dialog.getByRole('button', { name: 'Confirmar y guardar' }).click();

  await expect(page.locator('.movement-operation-notice'))
    .toContainText('Las notas se han sincronizado y verificado en ambas partes.');
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(2);
  expect(state.transferState.source.notes).toBe('Nota sincronizada');
  expect(state.transferState.counterpart.notes).toBe('Nota sincronizada');
});

test('editing a split child preserves every part and recalculates the parent total', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await page.goto('/movements');
  const splitRow = page.locator('.transactions-table tbody tr').filter({ hasText: 'Parte alimentación' }).first();
  await expect(splitRow).toBeVisible();
  await splitRow.getByRole('button', { name: 'Editar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Revisar cambios' });
  await expect(dialog.getByText(/Esta parte se guarda reenviando el desglose completo/)).toBeVisible();
  await dialog.getByLabel('Importe (unidades principales)').fill('-35,00');
  await dialog.getByRole('button', { name: 'Previsualizar cambios' }).click();
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).transactionWrites).toBe(0);
  await dialog.getByRole('button', { name: 'Confirmar y guardar' }).click();
  await expect(page.locator('.movement-operation-notice')).toContainText('Parte del desglose actualizada');
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(1);
  expect(state.splitState.parentAmount).toBe(-7_500);
  expect(state.splitState.children.map((child: { id: string }) => child.id)).toEqual(['synthetic-split-food', 'synthetic-split-other']);
  expect(state.splitState.children.map((child: { amount: number }) => child.amount)).toEqual([-3_500, -4_000]);
  expect(state.splitState.children.reduce((sum: number, child: { amount: number }) => sum + child.amount, 0)).toBe(state.splitState.parentAmount);
});

test('bulk category commit rejects a stale preview and requires a refreshed baseline', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await page.goto('/movements');
  const rowCheckbox = page.getByRole('checkbox', { name: 'Seleccionar Supermercado sintético' });
  await rowCheckbox.check();
  await page.getByLabel('Categoría de gasto para el lote').selectOption('synthetic-restaurants');
  await page.getByRole('button', { name: 'Previsualizar lote' }).click();
  await expect(page.locator('.movement-actions-toolbar').getByRole('status')).toContainText('Se comprobará que sus categorías no cambien');
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).categoryWrites).toBe(0);

  await request.post(fixtureApi + '/__test__/change-category', {
    data: { transactionId: 'synthetic-tx-1', categoryId: 'synthetic-restaurants' },
  });
  await page.getByRole('button', { name: 'Confirmar lote' }).click();
  await page.getByRole('alertdialog', { name: /Cambiar la categoría de/ }).getByRole('button', { name: 'Cambiar categoría' }).click();
  await expect(page.locator('.movement-actions-toolbar').getByRole('alert')).toContainText('La categoría cambió después de la previsualización');
  expect(await rowCheckbox.isChecked()).toBe(true);
  expect((await (await request.get(fixtureApi + '/__test__/state')).json()).categoryWrites).toBe(0);

  await page.getByRole('button', { name: 'Previsualizar lote' }).click();
  await page.getByRole('button', { name: 'Confirmar lote' }).click();
  await page.getByRole('alertdialog', { name: /Cambiar la categoría de/ }).getByRole('button', { name: 'Cambiar categoría' }).click();
  await expect(page.locator('.movement-operation-notice')).toContainText('Se ha confirmado la categoría de 1 movimiento');
  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.categoryWrites).toBe(0); // the concurrent change already satisfied the requested final state
  expect(state.lastCommittedChanges).toEqual([{ transactionId: 'synthetic-tx-1', categoryId: 'synthetic-restaurants' }]);
});

test('bulk category partial result keeps only pending rows selected for a fresh retry', async ({ page, request }) => {
  await request.post(fixtureApi + '/__test__/reset');
  await page.goto('/movements');
  const first = page.getByRole('checkbox', { name: 'Seleccionar Supermercado sintético' });
  const second = page.getByRole('checkbox', { name: 'Seleccionar Cafetería sin categoría sintética' });
  await first.check();
  await second.check();
  await page.getByLabel('Categoría de gasto para el lote').selectOption('synthetic-restaurants');
  await page.getByRole('button', { name: 'Previsualizar lote' }).click();
  await request.post(fixtureApi + '/__test__/mode', { data: { batchFailAtTransactionId: 'synthetic-tx-3' } });
  await page.getByRole('button', { name: 'Confirmar lote' }).click();
  await page.getByRole('alertdialog', { name: /Cambiar la categoría de/ }).getByRole('button', { name: 'Cambiar categoría' }).click();

  await expect(page.locator('.movement-actions-toolbar').getByRole('status')).toContainText('Solo quedan seleccionados los movimientos pendientes');
  expect(await first.isChecked()).toBe(false);
  expect(await second.isChecked()).toBe(true);
  let state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.categoryWrites).toBe(1);
  expect(state.lastCommittedChanges).toEqual([{ transactionId: 'synthetic-tx-1', categoryId: 'synthetic-restaurants' }]);

  await page.getByRole('button', { name: 'Previsualizar lote' }).click();
  await expect(page.locator('.movement-actions-toolbar').getByRole('status')).toContainText('1 movimientos de gasto');
  await page.getByRole('button', { name: 'Confirmar lote' }).click();
  await page.getByRole('alertdialog', { name: /Cambiar la categoría de/ }).getByRole('button', { name: 'Cambiar categoría' }).click();
  await expect(page.locator('.movement-operation-notice')).toContainText('Se ha confirmado la categoría de 1 movimiento');
  state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.categoryWrites).toBe(2);
  expect(state.lastCommittedChanges).toEqual([{ transactionId: 'synthetic-tx-3', categoryId: 'synthetic-restaurants' }]);
});

test('movement export previews all filtered rows before downloading CSV or JSON', async ({ page }) => {
  await page.goto('/movements');
  await page.getByLabel('Buscar').fill('Supermercado sintético');
  await expect(page.getByText('Supermercado sintético')).toBeVisible();
  await page.getByRole('button', { name: 'Preparar exportación' }).click();
  const preview = page.getByRole('region', { name: 'Previsualización de exportación de movimientos' });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('1 movimiento');
  await expect(preview).toContainText('Todas las categorías');

  const csvPromise = page.waitForEvent('download');
  await preview.getByRole('button', { name: 'Descargar CSV' }).click();
  const csvDownload = await csvPromise;
  expect(csvDownload.suggestedFilename()).toMatch(/^movimientos-filtrados-\d{4}-\d{2}-\d{2}\.csv$/);
  await expect(page.locator('.movement-manager').getByRole('status')).toContainText('Descarga iniciada');

  const jsonPromise = page.waitForEvent('download');
  await preview.getByRole('button', { name: 'Descargar JSON' }).click();
  const jsonDownload = await jsonPromise;
  expect(jsonDownload.suggestedFilename()).toMatch(/^movimientos-filtrados-\d{4}-\d{2}-\d{2}\.json$/);

  const xlsxPromise = page.waitForEvent('download');
  await preview.getByRole('button', { name: 'Descargar Excel (XLSX)' }).click();
  const xlsxDownload = await xlsxPromise;
  expect(xlsxDownload.suggestedFilename()).toMatch(/^movimientos-filtrados-\d{4}-\d{2}-\d{2}\.xlsx$/);
});

test('report export previews period, account scope and analysis currency before download', async ({ page }) => {
  await page.goto('/reports');
  const exportPanel = page.getByRole('region', { name: 'Exportación de informes' });
  await expect(exportPanel).toBeVisible();
  await exportPanel.getByRole('button', { name: 'Preparar exportación del informe' }).click();
  const preview = page.getByRole('region', { name: 'Previsualización de exportación del informe' });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('Periodo actual');
  await expect(preview).toContainText('Divisa de análisis');
  await expect(preview).toContainText('este informe agregado expresa los importes en la divisa de análisis');

  const csvPromise = page.waitForEvent('download');
  await preview.getByRole('button', { name: 'Descargar informe CSV' }).click();
  const csvDownload = await csvPromise;
  expect(csvDownload.suggestedFilename()).toMatch(/^informe-financiero-\d{4}-\d{2}-\d{2}\.csv$/);

  const jsonPromise = page.waitForEvent('download');
  await preview.getByRole('button', { name: 'Descargar informe JSON' }).click();
  const jsonDownload = await jsonPromise;
  expect(jsonDownload.suggestedFilename()).toMatch(/^informe-financiero-\d{4}-\d{2}-\d{2}\.json$/);

  await preview.getByRole('checkbox').check();

  const xlsxPromise = page.waitForEvent('download');
  await preview.getByRole('button', { name: 'Descargar libro Excel (XLSX)' }).click();
  const xlsxDownload = await xlsxPromise;
  expect(xlsxDownload.suggestedFilename()).toMatch(/^informe-financiero-\d{4}-\d{2}-\d{2}\.xlsx$/);

  const popupPromise = page.waitForEvent('popup');
  await preview.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).click();
  const pdfPreview = await popupPromise;
  await expect(pdfPreview.locator('h1')).toHaveText('Informe financiero');
  await expect(pdfPreview.getByRole('heading', { name: 'Anexo de movimientos del periodo actual' })).toBeVisible();
});

test('settings persist theme and regional formatting and reset only local preferences', async ({ page, request }) => {
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Centro de configuración' })).toBeVisible();
  await page.getByLabel('Tema').selectOption('light');
  await page.getByLabel('Formato de fechas e importes').selectOption('en-GB');
  await page.getByRole('button', { name: 'Guardar preferencias de interfaz' }).click();
  await expect(page.locator('.settings-center').getByRole('status')).toContainText('Preferencias de interfaz guardadas localmente');
  await expect.poll(async () => {
    const state = await (await request.get(fixtureApi + '/__test__/state')).json();
    return state.appPreferences;
  }).toEqual({ theme: 'light', locale: 'en-GB', setupCompleted: true, analysisHistoryMonths: 12 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-GB');

  const resetPreferencesButton = page.getByRole('button', { name: 'Restablecer preferencias locales' });
  await resetPreferencesButton.click();
  const resetPreferencesDialog = page.getByRole('alertdialog', { name: '¿Restablecer las preferencias?' });
  await expect(resetPreferencesDialog.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(resetPreferencesDialog).toHaveCount(0);
  await expect(resetPreferencesButton).toBeFocused();

  await resetPreferencesButton.click();
  await page.getByRole('alertdialog', { name: '¿Restablecer las preferencias?' }).getByRole('button', { name: 'Restablecer preferencias' }).click();
  await expect(page.locator('.settings-center').getByRole('status').filter({ hasText: 'Preferencias locales restablecidas' })).toBeVisible();
  await expect.poll(async () => {
    const state = await (await request.get(fixtureApi + '/__test__/state')).json();
    return state.appPreferences;
  }).toEqual({ theme: 'system', locale: 'es-ES', setupCompleted: false, analysisHistoryMonths: 12 });
  const finalState = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(finalState.currencyPreferences.displayCurrency).toBe('EUR');
  expect(finalState.accountScope).toEqual({ mode: 'all', accountIds: [] });
});


test('cash-flow projection separates actual movements, commitments and unsaved scenarios', async ({ page, request }) => {
  const submittedBodies: { horizonDays: number; reserveMinor?: number; recurringCandidateIds?: string[]; scenario?: { date: string; amountMinor: number; direction: 'income' | 'expense'; label: string } }[] = [];
  await page.route('**/api/v1/cash-flow/project', async (route) => {
    const body = route.request().postDataJSON() as { horizonDays: number; reserveMinor?: number; recurringCandidateIds?: string[]; scenario?: { date: string; amountMinor: number; direction: 'income' | 'expense'; label: string } };
    submittedBodies.push(body);
    const hasScenario = Boolean(body.scenario);
    const scenarioMinor = hasScenario ? (body.scenario.direction === 'expense' ? -body.scenario.amountMinor : body.scenario.amountMinor) : 0;
    const selectedRecurring = body.recurringCandidateIds?.includes('rc_aaaaaaaaaaaaaaaaaaaaaaaa') ?? false;
    const recurringMinor = selectedRecurring ? -2_000 : 0;
    const projection = {
      isEstimate: true, asOfDate: '2026-11-01', startDate: '2026-11-01', endDate: '2026-11-30',
      openingBalanceMinor: 200_000, endingBalanceMinor: 138_000 + scenarioMinor + recurringMinor,
      minimumProjectedBalanceMinor: 138_000 + scenarioMinor + recurringMinor, minimumBalanceDate: '2026-11-05',
      firstDeficitDate: null, reserveMinor: body.reserveMinor ?? null, firstReserveBreachDate: null,
      totalInflowMinor: 0, totalOutflowMinor: 62_000 + Math.abs(scenarioMinor), netChangeMinor: -62_000 + scenarioMinor,
      timeline: [{
        date: '2026-11-05', actualNetChangeMinor: -12_000, actualClearedCount: 0, actualPendingCount: 1, actualUnknownCount: 0,
        commitmentNetChangeMinor: -50_000, confirmedRecurringNetChangeMinor: 0,
        recurringCandidateNetChangeMinor: recurringMinor, scenarioNetChangeMinor: scenarioMinor,
        totalInflowMinor: 0, totalOutflowMinor: 62_000 + Math.abs(scenarioMinor) + Math.abs(recurringMinor),
        netChangeMinor: -62_000 + scenarioMinor + recurringMinor, projectedBalanceMinor: 138_000 + scenarioMinor + recurringMinor,
        belowReserve: null, eventIds: ['actual:internet', 'manual:rent'],
      }],
      sourceTotals: {
        actual_transaction: { inflowMinor: 0, outflowMinor: 12_000, netChangeMinor: -12_000, eventCount: 1 },
        manual_commitment: { inflowMinor: 0, outflowMinor: 50_000, netChangeMinor: -50_000, eventCount: 1 },
        confirmed_recurring: { inflowMinor: 0, outflowMinor: 0, netChangeMinor: 0, eventCount: 0 },
        recurring_candidate: { inflowMinor: 0, outflowMinor: Math.abs(recurringMinor), netChangeMinor: recurringMinor, eventCount: selectedRecurring ? 1 : 0 },
        scenario: { inflowMinor: 0, outflowMinor: Math.abs(scenarioMinor), netChangeMinor: scenarioMinor, eventCount: hasScenario ? 1 : 0 },
      },
      assumptions: ['Proyección sintética para E2E.'], warnings: [],
    };
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: {
        asOfDate: '2026-11-01', endDate: '2026-11-30', currency: 'EUR', openingBalanceMinor: 200_000,
        unknownOpeningAccounts: [],
        actualEvents: [{ id: 'actual:internet', date: '2026-11-05', amountMinor: -12_000, source: 'actual_transaction', label: 'Internet', clearedStatus: 'pending' }],
        manualEvents: [{ id: 'manual:rent', date: '2026-11-05', amountMinor: -50_000, source: 'manual_commitment', label: 'Alquiler' }],
        confirmedRecurringEvents: [],
        recurringCandidates: [{
          id: 'rc_aaaaaaaaaaaaaaaaaaaaaaaa', payee: 'Suscripción sintética', occurrenceCount: 4,
          estimatedIntervalDays: 30, estimatedFrequency: 'mensual', meanAbsoluteAmountMinor: 2_000,
          amountDeviationPercent: 0, nextDate: '2026-11-15', upcomingEventsCount: 1,
          signals: ['Cuatro cargos mensuales.'], warnings: ['Candidato estadístico, no confirmado.'],
        }],
        recurringCandidateEvents: [{ id: 'candidate:subscription', candidateId: 'rc_aaaaaaaaaaaaaaaaaaaaaaaa', date: '2026-11-15', amountMinor: -2_000, source: 'recurring_candidate', label: 'Suscripción sintética' }],
        scenarioEvents: hasScenario ? [{ id: 'scenario:unsaved', date: body.scenario.date, amountMinor: scenarioMinor, source: 'scenario', label: body.scenario.label }] : [],
        duplicateCommitmentIds: [], possibleDuplicateCommitments: [],
        projection,
        notes: ['Saldo actual comunicado por Actual; no es saldo bancario garantizado.'],
      } }),
    });
  });

  await page.goto('/planning');
  await expect(page.getByRole('heading', { name: 'Planificación', level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Saldo estimado y flujo de caja' })).toBeVisible();
  await page.getByRole('button', { name: 'Calcular flujo de caja' }).click();
  await expect(page.getByText('Saldo final proyectado')).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Estado (confirmado / pendiente / desconocido)' })).toBeVisible();
  await expect(page.getByText('Proyección determinista')).toBeVisible();

  const cashPanel = page.locator('article.planning-panel').filter({ has: page.getByRole('heading', { name: 'Saldo estimado y flujo de caja' }) });
  await expect(cashPanel.getByText('Suscripción sintética')).toBeVisible();
  await cashPanel.getByRole('checkbox', { name: 'Incluir Suscripción sintética como hipótesis' }).check();
  await cashPanel.getByRole('button', { name: 'Recalcular con las recurrencias seleccionadas' }).click();
  await expect(cashPanel.getByRole('status')).toContainText('hipótesis seleccionadas');
  await expect(cashPanel.getByRole('cell', { name: 'Candidato hipotético' })).toBeVisible();
  await cashPanel.getByLabel('Fecha', { exact: true }).fill('2026-11-05');
  await cashPanel.getByLabel('Importe (EUR)', { exact: true }).fill('12.50');
  await cashPanel.getByLabel('Descripción', { exact: true }).fill('Compra hipotética');
  await cashPanel.getByRole('button', { name: 'Simular sin guardar' }).click();
  await expect(cashPanel.getByRole('status')).toContainText('No se ha guardado ni modificado Actual Budget');
  expect(submittedBodies).toHaveLength(3);
  expect(submittedBodies[0]).not.toHaveProperty('scenario');
  expect(submittedBodies[1].recurringCandidateIds).toEqual(['rc_aaaaaaaaaaaaaaaaaaaaaaaa']);
  expect(submittedBodies[2].recurringCandidateIds).toEqual(['rc_aaaaaaaaaaaaaaaaaaaaaaaa']);
  expect(submittedBodies[2].scenario).toMatchObject({ date: '2026-11-05', amountMinor: 1_250, direction: 'expense', label: 'Compra hipotética' });

  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});

test('budget improvement preferences, proposals, combined simulation and saved scenario remain local', async ({ page, request }) => {
  let classification = 'unclassified';
  let savedScenarios: Record<string, unknown>[] = [];
  let decisions: { proposalId: string; status: 'accepted' | 'rejected' | 'postponed'; updatedAt: string }[] = [];
  const analysis = () => ({
    asOfDate: '2026-11-01', currency: 'EUR', accountScope: { label: 'Todas las cuentas abiertas' },
    baseline: {
      currency: 'EUR', startDate: '2026-05-01', endDate: '2026-10-31', periodMonths: 6,
      monthlyIncomeMinor: 250_000, monthlyExpenseMinor: 190_000, monthlySavingsMinor: 60_000,
      savingsRatePercent: 24, transactionCount: 30, unconvertedTransactionCount: 0,
    },
    proposals: classification === 'flexible' ? [{
      id: 'flexible-spend:flex:2026-05-01:2026-10-31', categoryId: 'flex', categoryName: 'Gasto flexible sintético',
      suggestedReductionPercent: 5, observedMonthlyExpenseMinor: 10_000,
      estimatedMonthlySavingsMinor: 500, estimatedAnnualSavingsMinor: 6_000, confidence: 'high',
      explanation: 'Has marcado esta categoría como flexible. Una reducción hipotética del 5 % permite evaluar el gasto observado.',
      priorityRank: 1, priorityReason: 'Prioridad por margen basada en el ahorro mensual observado.', goalImpact: null,
      evidence: { signal: 'recent_increase', periodMonths: 6, transactionCount: 12, observedExpenseMinor: 60_000, budgetedMinor: null, budgetSpentMinor: null, latestMonthExpenseMinor: 10_000, priorMonthsAverageExpenseMinor: 9_000, rule: 'Fixture sintético.' },
      assumptions: ['Ahorro hipotético.'], warnings: [],
    }] : [],
    categoryChoices: [{ categoryId: 'flex', categoryName: 'Gasto flexible sintético', classification }],
    goal: 'increase_monthly_margin', decisions, scenarios: savedScenarios, warnings: [],
    savingsGoals: [], savingsGoalContextStatus: 'not_configured', savingsGoalContextWarnings: [],
  });

  await page.route('**/api/v1/budget-improvements**', async (route) => {
    const requestUrl = new URL(route.request().url());
    if (route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: analysis() }) });
    }
    if (requestUrl.pathname.endsWith('/preferences') && route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { categories: { classification: string }[] };
      classification = body.categories[0]?.classification ?? 'unclassified';
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: body }) });
    }
    if (requestUrl.pathname.endsWith('/simulate') && route.request().method() === 'POST') {
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ data: {
          baseline: analysis().baseline, accountScope: analysis().accountScope, warnings: [],
          simulation: {
            isEstimate: true, currency: 'EUR', baselineMonthlySavingsMinor: 60_000,
            estimatedMonthlySavingsMinor: 500, estimatedAnnualSavingsMinor: 6_000,
            projectedMonthlySavingsMinor: 60_500, projectedAnnualSavingsMinor: 726_000,
            selectedCategories: [{ categoryId: 'flex', categoryName: 'Gasto flexible sintético', reductionPercent: 5, monthlySavingsMinor: 500 }],
            assumptions: ['Escenario hipotético.'], warnings: [],
          },
          goalImpacts: [],
          goal: 'increase_monthly_margin',
          comparison: {
            baselineMonthlySavingsMinor: 60_000, scenarioMonthlySavingsMinor: 60_500,
            improvementMonthlyMinor: 500, referenceStartDate: '2026-05-01', referenceEndDate: '2026-10-31',
          },
        } }),
      });
    }
    if (requestUrl.pathname.endsWith('/decisions') && route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON() as { proposalId: string; status: 'accepted' | 'rejected' | 'postponed'; periodMonths: number };
      decisions = [{ proposalId: body.proposalId, status: body.status, updatedAt: '2026-11-01T12:00:00.000Z' }];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: decisions[0] }) });
    }
    if (requestUrl.pathname.endsWith('/scenarios') && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as { name: string };
      const scenario = {
        id: '00000000-0000-4000-8000-000000000001', name: body.name,
        currency: 'EUR', startDate: '2026-05-01', endDate: '2026-10-31',
        reductions: [{ categoryId: 'flex', reductionPercent: 5 }],
        estimatedMonthlySavingsMinor: 500, estimatedAnnualSavingsMinor: 6_000, createdAt: '2026-11-01T10:00:00.000Z',
        comparisonStatus: 'comparable',
        comparison: {
          baselineMonthlySavingsMinor: 60_000, estimatedMonthlySavingsMinor: 500,
          projectedMonthlySavingsMinor: 60_500, estimatedAnnualSavingsMinor: 6_000,
          projectedAnnualSavingsMinor: 726_000,
          assumptions: ['Cada reducción se aplica al promedio observado.'], warnings: [],
        },
      };
      savedScenarios = [scenario];
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ data: scenario }) });
    }
    if (requestUrl.pathname.includes('/scenarios/') && route.request().method() === 'DELETE') {
      savedScenarios = [];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { deleted: true } }) });
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Ruta E2E no disponible.' } }) });
  });

  await page.goto('/planning');
  await expect(page.getByRole('heading', { name: 'Propuestas personalizadas y simulaciones' })).toBeVisible();
  const improvementPanel = page.locator('article.planning-panel').filter({ has: page.getByRole('heading', { name: 'Propuestas personalizadas y simulaciones' }) });
  await expect(improvementPanel.getByText('No hay propuestas fiables todavía.')).toBeVisible();
  await improvementPanel.getByLabel('Gasto flexible sintético').selectOption('flexible');
  await improvementPanel.getByRole('button', { name: 'Guardar prioridades' }).click();
  await expect(improvementPanel.getByRole('heading', { name: 'Propuestas basadas en evidencia (1)' })).toBeVisible();
  await expect(improvementPanel.getByText(/Ahorro hipotético sugerido al 5 %/)).toBeVisible();
  await expect(improvementPanel.getByText(/Prioridad #1: Prioridad por margen/)).toBeVisible();
  await expect(improvementPanel.getByText(/Ahorro neto mensual hipotético tras adoptar solo esta propuesta/)).toBeVisible();
  await expect(improvementPanel.getByText(/Señal: aumento frente a la media histórica/)).toBeVisible();
  await improvementPanel.getByRole('button', { name: 'Aceptar propuesta' }).click();
  await expect(improvementPanel.getByText('Decisión: accepted')).toBeVisible();
  await improvementPanel.getByRole('button', { name: 'Posponer' }).click();
  await expect(improvementPanel.getByText('Decisión: postponed')).toBeVisible();
  await improvementPanel.getByRole('button', { name: 'Descartar' }).click();
  await expect(improvementPanel.getByText('Decisión: rejected')).toBeVisible();
  await improvementPanel.getByRole('button', { name: 'Simular selección' }).click();
  await expect(improvementPanel.getByText('Ahorro adicional estimado / mes')).toBeVisible();
  await expect(improvementPanel.getByText(/Comparación del escenario · periodo/)).toBeVisible();
  await improvementPanel.getByLabel('Nombre del escenario').fill('Ajuste flexible');
  await improvementPanel.getByRole('button', { name: 'Guardar escenario local' }).click();
  await expect(improvementPanel.getByText('Escenario guardado como metadatos locales')).toBeVisible();
  await expect(improvementPanel.getByRole('heading', { name: 'Escenarios guardados (1)' })).toBeVisible();
  await expect(improvementPanel.getByText(/Comparación sobre la misma base/)).toBeVisible();
  await improvementPanel.getByRole('button', { name: 'Eliminar escenario' }).click();
  await expect(improvementPanel.getByRole('heading', { name: 'Escenarios guardados (1)' })).toHaveCount(0);
  await expect(improvementPanel.getByText('Ajuste flexible')).toHaveCount(0);

  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.categoryWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});

test('budget alerts can create, edit, trigger, snooze and deduplicate an in-app rule', async ({ page, request }) => {
  let rules: { id: string; categoryId: string; metric: string; threshold: number; enabled: boolean }[] = [];
  let snoozed = false;
  await page.route('**/api/v1/budget-alerts**', async (route) => {
    const url = new URL(route.request().url());
    const month = url.searchParams.get('month') ?? '2026-11';
    if (route.request().method() === 'GET') {
      const alerts = rules.filter((rule) => rule.enabled && !snoozed).map((rule) => ({
        eventId: rule.id.replace(/-/g, '').slice(0, 32), ruleId: rule.id,
        categoryId: rule.categoryId, categoryName: 'Alimentación sintética',
        metric: rule.metric, threshold: rule.threshold, observedValue: 20,
        month, message: 'El gasto supera el presupuesto de Alimentación sintética en un 20 %.',
        status: 'active', currency: 'EUR',
      }));
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ data: {
          month, evaluatedAt: '2026-11-01T12:00:00.000Z', currency: 'EUR', rules, alerts,
          categories: [{ categoryId: 'synthetic-food', categoryName: 'Alimentación sintética', budgetedMinor: 100_000, spentMinor: 120_000, state: 'budgeted', hidden: false }],
          warnings: [],
        } }),
      });
    }
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { rules: typeof rules };
      rules = body.rules;
      snoozed = false;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: rules }) });
    }
    if (route.request().method() === 'PATCH') {
      snoozed = true;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { status: 'snoozed' } }) });
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Ruta E2E no disponible.' } }) });
  });

  await page.goto('/budgets');
  await expect(page.getByRole('heading', { name: 'Presupuestos por categoría' })).toBeVisible();
  const alertsPanel = page.locator('article.planning-panel').filter({ has: page.getByRole('heading', { name: 'Alertas presupuestarias locales' }) });
  await expect(alertsPanel.getByRole('heading', { name: 'Reglas configuradas (0)' })).toBeVisible();
  await alertsPanel.getByLabel('Categoría').selectOption('synthetic-food');
  await alertsPanel.getByLabel('Qué medir').selectOption('overspend_percent');
  await alertsPanel.getByLabel('Umbral (%)').fill('10');
  await alertsPanel.getByRole('button', { name: 'Añadir regla' }).click();
  await alertsPanel.getByRole('button', { name: 'Guardar reglas' }).click();
  await expect(alertsPanel.getByRole('heading', { name: 'Avisos del periodo (1)' })).toBeVisible();
  await expect(alertsPanel.getByText('Exceso relativo sobre presupuesto · 10 %', { exact: true })).toBeVisible();
  await expect(alertsPanel.getByText(/Asignado:.*Gastado:.*Disponible:/)).toBeVisible();
  await alertsPanel.getByRole('link', { name: 'Ver detalle en Presupuestos' }).click();
  await expect(page).toHaveURL(/#budget-category-synthetic-food$/);

  await alertsPanel.getByRole('button', { name: 'Editar' }).click();
  await alertsPanel.getByLabel('Umbral (%)').fill('15');
  await alertsPanel.getByRole('button', { name: 'Actualizar regla' }).click();
  await alertsPanel.getByRole('button', { name: 'Guardar reglas' }).click();
  await expect(alertsPanel.getByText('Exceso relativo sobre presupuesto · 15 %', { exact: true })).toBeVisible();
  await expect(alertsPanel.getByRole('heading', { name: 'Avisos del periodo (1)' })).toBeVisible();
  await alertsPanel.getByRole('button', { name: 'Posponer 7 días' }).click();
  await expect(alertsPanel.getByRole('heading', { name: 'Avisos del periodo (0)' })).toBeVisible();

  const state = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.categoryWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});
