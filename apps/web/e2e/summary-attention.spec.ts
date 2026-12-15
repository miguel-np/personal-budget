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
  const budgetRequest = page.waitForRequest((request) => request.url().endsWith('/api/v1/budgets/2025-03'));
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
