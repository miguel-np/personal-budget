import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';
const attention = { name: 'Qué merece tu atención' };

test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

test('Resumen prepara la revisión del mes elegido sin generarla', async ({ page }) => {
  let reviewWrites = 0;
  await page.route('**/api/v1/reviews/periodic', (route) => {
    if (route.request().method() === 'POST') reviewWrites++;
    return route.continue();
  });
  await page.goto('/');
  const month = page.getByLabel('Selecciona un mes');
  await month.fill('2025-03');
  const review = page.getByRole('link', { name: 'Revisar el mes' });
  await expect(review).toHaveAttribute('href', '/review?month=2025-03');
  await review.focus();
  await review.press('Enter');
  await expect(page).toHaveURL('/review?month=2025-03');
  await expect(page.getByRole('heading', { level: 1, name: 'Revisión financiera' })).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Sección no encontrada' })).toHaveCount(0);
  await expect(page.getByLabel('Periodo de revisión')).toHaveValue('monthly');
  await expect(page.getByLabel('Fecha de referencia de la revisión')).toHaveValue('2025-03-01');
  await expect(page.getByRole('button', { name: 'Iniciar revisión' })).toBeEnabled();
  expect(reviewWrites).toBe(0);
  await page.goBack();
  await expect(month).toHaveValue('2025-03');
  await page.getByRole('button', { name: 'Año', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Abrir revisión financiera' })).toHaveAttribute('href', '/review');
  await page.getByRole('button', { name: 'Mes', exact: true }).click();
  await month.fill('2025-03');
  await review.click();
  await page.getByRole('button', { name: 'Iniciar revisión' }).click();
  const movementsRequest = page.waitForRequest((request) => request.url().includes('/api/v1/transactions?'));
  await page.getByRole('button', { name: 'Abrir detalle' }).first().click();
  const query = new URL((await movementsRequest).url()).searchParams;
  expect(query.get('startDate')).toBe('2025-03-01');
  expect(query.get('endDate')).toBe('2025-03-31');
  expect(query.get('uncategorized')).toBe('true');
});

test('las señales tienen prioridad, límite de tres y enlace al mes del presupuesto', async ({ page }) => {
  await page.route('**/api/v1/intelligence/findings?**', async (route) => {
    const response = await route.fetch();
    const { data } = await response.json();
    const seed = data.findings[0];
    const make = (name: string, priority: string, reviewStatus = 'new') => ({
      ...seed, title: name, id: name, priority, reviewStatus, type: 'budget-overspend',
      navigationTarget: '/budgets', period: { startDate: '2025-03-01', endDate: '2025-03-31' },
      relatedTransactions: [],
    });
    await route.fulfill({ json: { data: { ...data, findings: [
      make('Señal baja', 'low'), make('Señal media', 'medium'), make('Señal alta', 'high'),
      make('Otra señal media', 'medium'), make('Señal ya resuelta', 'high', 'reviewed'),
    ] } } });
  });
  await page.goto('/');
  const panel = page.getByRole('article', attention);
  await expect(panel.getByRole('heading', { level: 4 })).toHaveText(['Señal alta', 'Señal media', 'Otra señal media']);
  await expect(panel.getByRole('button', { name: 'Ver todos los hallazgos' })).toBeVisible();
  const budgetRequest = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/v1/budgets/2025-03');
  await panel.getByRole('button', { name: 'Abrir presupuesto' }).first().click();
  await expect(page).toHaveURL('/budgets?month=2025-03');
  await budgetRequest;
  await expect(page.locator('input[type="month"]')).toHaveValue('2025-03');
});

test('sin datos completos no muestra un falso todo en orden y permite reintentar', async ({ page }) => {
  let response = 'error';
  await page.route('**/api/v1/intelligence/findings?**', (route) => {
    if (response === 'error') return route.fulfill({ status: 503, json: { error: { message: 'Servicio no disponible.' } } });
    return route.fulfill({ json: { data: { findings: [], warnings: response === 'partial' ? ['Faltan datos de una cuenta.'] : [] } } });
  });
  await page.goto('/');
  const panel = page.getByRole('article', attention);
  await expect(panel.getByRole('alert')).toContainText('Señales no disponibles');
  await expect(panel.getByText('No hay señales pendientes', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Compromiso sintético')).toBeVisible();
  response = 'partial';
  await panel.getByRole('button', { name: 'Volver a cargar señales' }).click();
  await expect(panel.getByRole('heading', attention)).toBeFocused();
  await expect(panel.getByText('No hay señales en los datos disponibles', { exact: true })).toBeVisible();
  await expect(panel.getByText('Faltan datos de una cuenta.')).toBeVisible();
  response = 'empty';
  await page.reload();
  await expect(panel.getByText('No hay señales pendientes', { exact: true })).toBeVisible();
});

test('Resumen presenta el importe observado en su divisa sin convertir fechas ni recuentos', async ({ page }) => {
  const source = 'finance-core.buildFinancialAnomalyFindings';
  const date = '2026-10-12';
  const evidence = (label: string, value: string | number, producer = source) => ({ label, value, source: producer, rule: 'Evidencia sintética' });
  await page.route('**/api/v1/intelligence/findings?**', async (route) => {
    const response = await route.fetch();
    const { data } = await response.json();
    const seed = data.findings[0];
    const make = (kind: string, title: string, currency: string, items: ReturnType<typeof evidence>[]) => ({
      ...seed, type: 'financial-anomaly', id: kind, title, currency,
      impactMinor: kind === 'frequency-change' ? null : 2500,
      metrics: { anomalyKind: kind, observedMinor: 2500 },
      evidence: items, reviewStatus: 'new',
    });
    await route.fulfill({ json: { data: { ...data, findings: [
      make('new-payee', 'Comercio nuevo', 'EUR', [
        evidence('Importe observado', 2500), evidence('Fecha del cargo observado', date),
        evidence('Cargos históricos comparables', 0),
      ]),
      make('transaction-outlier', 'Importe inusual', 'GBP', [
        evidence('Importe observado', 2500), evidence('Observaciones históricas', 4),
        evidence('Importe observado', 2501), evidence('Importe observado', 2500, 'Otro productor'),
      ]),
      make('frequency-change', 'Frecuencia inusual', 'EUR', [
        evidence('Umbral de activación', 3), evidence('Operaciones del periodo', 12),
      ]),
    ] } } });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const panel = page.getByRole('article', attention);
  const card = (name: string) => panel.locator('.decision-item').filter({ has: page.getByRole('heading', { name, exact: true }) });
  for (const name of ['Comercio nuevo', 'Importe inusual', 'Frecuencia inusual']) {
    const toggle = card(name).getByText('Ver evidencia y criterio', { exact: true });
    await toggle.press('Enter');
    await expect(toggle).toBeFocused();
    await expect(card(name).locator('details')).toHaveAttribute('open', '');
  }
  const lines = (name: string) => card(name).locator('.decision-evidence li');
  const eur = lines('Comercio nuevo').first();
  const gbp = lines('Importe inusual').first();
  await expect(eur).toHaveText(/^Importe observado:\s*25,00\s*€\s*Fuente:/u);
  await expect(gbp).toHaveText(/^Importe observado:\s*25,00\s*GBP\s*Fuente:/u);
  await expect(lines('Comercio nuevo').nth(1)).toHaveText(/^Fecha del cargo observado:\s*2026-10-12\s*Fuente:/u);
  await expect(lines('Comercio nuevo').nth(2)).toHaveText(/^Cargos históricos comparables:\s*0\s*Fuente:/u);
  await expect(lines('Importe inusual').nth(1)).toHaveText(/^Observaciones históricas:\s*4\s*Fuente:/u);
  await expect(lines('Importe inusual').nth(2)).toHaveText(/^Importe observado:\s*2501\s*Fuente:/u);
  await expect(lines('Importe inusual').nth(3)).toHaveText(/^Importe observado:\s*2500\s*Fuente:/u);
  await expect(lines('Frecuencia inusual').first()).toHaveText(/^Umbral de activación:\s*3\s*Fuente:/u);
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await gbp.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(gbp).toBeInViewport({ ratio: 0.99 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

for (const viewport of [{ width: 320, height: 640 }, { width: 1340, height: 900 }]) {
  test(`Resumen distingue los tres orígenes de próximos cargos e ingresos a ${viewport.width} px`, async ({ page }) => {
    const date = '2026-12-15';
    const shared = { date, amountMinor: 2400, direction: 'expense', currency: 'EUR' };
    const planning = {
      asOfDate: '2026-12-14', currency: 'EUR', warnings: [],
      history: { monthlyIncomeMinor: 0, monthlyExpenseMinor: 0, assumptions: [], warnings: [] },
      calendarItems: [
        { ...shared, id: 'manual-1', title: 'Pago que planifiqué', source: 'manual_commitment' },
        { ...shared, id: 'actual:movement-test', title: 'Cargo en el registro', source: 'actual_transaction' },
        { ...shared, id: 'candidate-1', title: 'Posible suscripción', source: 'recurring_candidate' },
        { ...shared, id: 'candidate-2', title: 'Patrón de divisa desconocida', source: 'recurring_candidate', currency: null },
      ],
    };
    const writes: string[] = [];
    page.on('request', (entry) => {
      if (new URL(entry.url()).pathname.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method());
    });
    await page.route(/\/api\/v1\/planning(?:\?[^#]*)?$/, (route) => route.fulfill({ json: {
      data: new URL(route.request().url()).searchParams.has('month') ? { ...planning, calendarItems: [] } : planning,
    } }));
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: viewport.width === 320 ? 'dark' : 'light', reducedMotion: 'reduce' });
    await page.goto('/');
    const panel = page.getByRole('article', { name: 'Próximos cargos e ingresos' });
    const row = (title: string) => panel.getByRole('listitem').filter({ hasText: title });
    const candidate = row('Posible suscripción');
    await expect(candidate).toContainText('Fecha estimada:');
    await expect(candidate).toContainText('Importe estimado');
    await expect(candidate).toContainText('Patrón sin confirmar');
    await expect(candidate).toContainText('Fuera del flujo de caja de base. Si está disponible, se puede simular.');
    const unknownCurrency = row('Patrón de divisa desconocida');
    await expect(unknownCurrency).toContainText('Fecha estimada:');
    await expect(unknownCurrency).toContainText('Importe no disponible: divisa de origen desconocida');
    await expect(unknownCurrency).not.toContainText(/Importe estimado|24,00|se puede simular/);
    const manual = row('Pago que planifiqué');
    await expect(manual).toContainText('Compromiso previsto');
    await expect(manual).not.toContainText('Importe estimado');
    const actual = row('Cargo en el registro');
    await expect(actual).toContainText('Anotado en la cuenta');
    await expect(actual).not.toContainText(/confirmado|liquidado|Importe estimado/i);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    const movementsRequest = page.waitForRequest((entry) => {
      const url = new URL(entry.url());
      return url.pathname === '/api/v1/transactions' && url.searchParams.get('startDate') === date;
    });
    const movementButton = actual.getByRole('button', { name: 'Ver movimiento' });
    await movementButton.focus();
    await expect(movementButton).toBeFocused();
    await movementButton.press('Enter');
    await expect(page).toHaveURL('/movements');
    const query = new URL((await movementsRequest).url()).searchParams;
    expect(query.get('endDate')).toBe(date);
    expect(writes).toEqual([]);
  });
}
