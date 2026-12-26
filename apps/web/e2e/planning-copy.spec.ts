import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const planningDisclosure = 'La aplicación comprueba los importes que Ollama extrae de tu petición. El modelo no calcula las cifras.';

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('planning explains the roles of the local AI and calculation without saving', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const conversationRequests: unknown[] = [];
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') posts.push(new URL(request.url()).pathname);
  });
  await page.route('**/api/v1/planning/conversation/preview', (route) => {
    conversationRequests.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: {
      status: 'ready', saved: false, goal: {
        name: 'Fondo de ejemplo', targetAmountMinor: 120000, initialAmountMinor: 20000, targetDate: '2027-10-01', currency: 'EUR',
      },
      hypotheticalExpense: null, manualCommitments: [],
      scenarios: [{ label: 'Escenario sintético', monthlyContributionMinor: 10000, projection: {
        projectedBalanceMinor: 120000, projectedProgressPercent: 100, requiredMonthlyContributionMinor: 10000,
        achievableUnderCashFlow: true, estimatedCompletionDate: null, warnings: [],
      } }],
      sources: { historyStartDate: '2026-03-01', historyEndDate: '2026-11-30', monthsWithData: 9, transactionCount: 9,
        accountScope: { label: 'Cuentas de prueba' }, commitmentsConsidered: 0, unconfirmedRecurringCandidatesExcluded: 0 },
      assumptions: [planningDisclosure], warnings: [],
    } } });
  });
  await page.goto('/planning');
  const conversation = page.getByRole('article', { name: 'Planifica tu ahorro en lenguaje natural' });
  await expect(conversation.getByText(/Ollama interpreta tu petición\. La aplicación comprueba los datos, calcula las cifras y no guarda la simulación\./u)).toBeVisible();
  const forecast = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Simulación presupuestaria explicable', exact: true }) });
  await expect(forecast.getByText(/Simular no guarda el escenario ni crea o modifica movimientos/)).toBeVisible();
  const improvements = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Propuestas personalizadas y simulaciones', exact: true }) });
  await expect(improvements.getByText('MEJORA PRESUPUESTARIA', { exact: true })).toBeVisible();
  expect(posts).toEqual([]);

  const message = 'Quiero ahorrar 1.200 € para octubre de 2027.';
  await conversation.getByRole('textbox', { name: '¿Qué quieres planificar?' }).fill(message);
  await conversation.getByRole('button', { name: 'Simular plan', exact: true }).press('Enter');
  await conversation.getByText('Ver supuestos del cálculo', { exact: true }).press('Enter');
  await expect(conversation.getByText(planningDisclosure, { exact: true })).toBeVisible();
  await expect(conversation.getByText(/ESTIMACIÓN · NO ES UNA GARANTÍA · NO GUARDADA/)).toBeVisible();
  expect(conversationRequests).toEqual([{ message }]);
  await forecast.getByRole('button', { name: 'Simular escenario' }).press('Enter');
  await expect(forecast.getByRole('region', { name: 'Proyección mensual de ingresos, gastos y ahorro' })).toBeVisible();
  expect(posts).toEqual(['/api/v1/planning/conversation/preview', '/api/v1/forecasts/simulate']);
});

test('one category and one imported movement use sensible labels without saving an import', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/');
  const breakdown = page.locator('article.panel').filter({ has: page.getByRole('heading', { name: 'Gastos por categoría', exact: true }) });
  await expect(breakdown.getByText('Categorías: 1', { exact: true })).toBeVisible();
  await page.goto('/reports');
  await page.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
  const reportPreview = page.getByRole('region', { name: 'Previsualización de exportación del informe' });
  await reportPreview.getByText('Contenido, conversiones y avisos', { exact: true }).press('Enter');
  await expect(reportPreview.getByText(/1 categoría de gasto y 1 categoría de ingreso/)).toBeVisible();

  await page.goto('/movements');
  await page.getByRole('button', { name: 'Importar un extracto' }).press('Enter');
  await page.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({
    name: 'extracto-sintetico.csv', mimeType: 'text/csv',
    buffer: Buffer.from('date;description;amount\n2026-10-12;Movimiento de prueba sintético;12,50\n'),
  });
  const controls = page.locator('.csv-controls-top');
  await controls.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await controls.getByLabel('Formato de fecha').selectOption('iso');
  await controls.getByLabel('Separador decimal').selectOption(',');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).press('Enter');
  await expect(page.getByText('Previsualización: 1 nuevo, 0 posibles coincidencias, 0 errores.', { exact: true })).toBeVisible();
  const state = await (await request.get(fixture + '/__test__/state')).json();
  expect(state.importPreviewCount).toBe(1);
  expect(state.commitCount).toBe(0);
});
