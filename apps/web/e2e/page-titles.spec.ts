import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';

const sections = [
  ['/', 'Resumen'], ['/movements', 'Movimientos'], ['/accounts', 'Cuentas'],
  ['/patrimony', 'Patrimonio y documentos'], ['/reports', 'Informes'],
  ['/budgets', 'Presupuestos'], ['/planning', 'Planificación'],
  ['/intelligence', 'Inteligencia financiera'], ['/review', 'Revisión financiera'],
  ['/goals', 'Objetivos'], ['/assistant', 'Asistente'], ['/settings', 'Configuración'],
] as const;

test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

test('the tab identifies each section without showing details from its address', async ({ page }) => {
  for (const [path, title] of sections) {
    await page.goto(path + '?startDate=2026-03-04&endDate=2026-03-24&account=cuenta-privada');
    await expect(page).toHaveTitle(title + ' · Personal Budget');
  }

  await page.goto('/cuenta-privada');
  await expect(page.getByRole('heading', { name: 'Sección no encontrada' })).toBeVisible();
  await expect(page).toHaveTitle('Sección no encontrada · Personal Budget');
});

test('the tab follows keyboard navigation, Back and Forward', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  await expect(page).toHaveTitle('Resumen · Personal Budget');
  await page.getByRole('button', { name: 'Todas las secciones' }).press('Enter');
  const navigation = page.getByRole('navigation', { name: 'Secciones de la aplicación' });
  await navigation.getByRole('link', { name: 'Movimientos', exact: true }).press('Enter');
  await expect(page).toHaveTitle('Movimientos · Personal Budget');
  await page.goBack();
  await expect(page).toHaveTitle('Resumen · Personal Budget');
  await page.goForward();
  await expect(page).toHaveTitle('Movimientos · Personal Budget');
});

test('the tab identifies setup, recovery and return to the settings page', async ({ page }) => {
  await page.goto('/settings');
  await expect(page).toHaveTitle('Configuración · Personal Budget');
  const reviewLink = page.getByRole('link', { name: 'Revisar configuración inicial' });
  await expect(reviewLink).toBeVisible();
  let readinessFailure = true;
  await page.route('**/ready', async (route) => {
    if (!readinessFailure || new URL(page.url()).pathname !== '/setup') return route.continue();
    readinessFailure = false;
    return route.fulfill({ status: 503, body: 'Temporalmente no disponible' });
  });

  await reviewLink.click();
  await expect(page.getByRole('heading', { name: 'Configuración inicial' })).toBeVisible();
  await expect(page).toHaveTitle('Configuración inicial · Personal Budget');
  await page.getByRole('button', { name: 'Reintentar' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Preferencias actuales' })).toBeVisible();
  await expect(page).toHaveTitle('Configuración inicial · Personal Budget');
  await page.getByRole('button', { name: 'Volver a Configuración' }).click();
  await expect(page).toHaveTitle('Configuración · Personal Budget');
});

test('first-time setup gets its own tab title before the first summary', async ({ page, request }) => {
  expect((await request.put(fixtureApi + '/api/v1/preferences/app', { data: { setupCompleted: false } })).ok()).toBe(true);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Bienvenido a Personal Budget' })).toBeVisible();
  await expect(page).toHaveTitle('Configuración inicial · Personal Budget');
  await page.getByRole('button', { name: 'Ver mi resumen' }).click();
  await expect(page).toHaveTitle('Resumen · Personal Budget');
});
