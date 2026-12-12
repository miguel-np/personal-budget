import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

test('financial intelligence exposes evidence and persists review state without local AI', async ({ page }) => {
  await page.goto('/intelligence');
  await expect(page.getByRole('heading', { name: 'Centro de inteligencia financiera' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sección no encontrada' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar' })).toBeVisible();
  await expect(page.getByText(/Fuente: finance-core\.normalizeTransactions/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Explicar con IA local' })).toHaveCount(0);
  await page.locator('.intelligence-card').filter({ hasText: 'Hay movimientos pendientes de clasificar' }).getByRole('button', { name: 'Marcar útil' }).click();
  await expect(page.locator('.form-alert.success')).toContainText('Hallazgo marcado como útil.');
  await page.getByLabel('Estado de revisión').selectOption('reviewed');
  await expect(page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar' })).toBeVisible();
  await expect(page.getByText('Útil confirmado', { exact: true })).toBeVisible();
});

test('dashboard turns existing analyses into traceable financial decisions', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Decide qué hacer ahora' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Asuntos que necesitan atención' })).toBeVisible();
  await expect(page.getByText('Hay movimientos sintéticos sin categoría en el periodo. No se aplican categorías automáticamente.')).toBeVisible();
  const uncategorizedFinding = page.locator('.decision-item')
    .filter({ hasText: 'Hay movimientos sintéticos sin categoría en el periodo.' });
  await uncategorizedFinding.getByText('Ver evidencia y criterio').click();
  await expect(uncategorizedFinding.getByText(/Fuente: finance-core\.normalizeTransactions/)).toBeVisible();
  await expect(uncategorizedFinding).toContainText('Periodo:');
  await expect(uncategorizedFinding).toContainText('Ámbito: Todas las cuentas abiertas');
  await expect(uncategorizedFinding).toContainText('Motivo de prioridad: Prioridad informativa en el fixture sintético.');
  await expect(uncategorizedFinding).toContainText('Importe asociado a la señal');
  await expect(page.getByRole('heading', { name: 'Próximos compromisos y previsión' })).toBeVisible();
  await expect(page.getByText('Compromiso sintético')).toBeVisible();
  await expect(page.getByText(/Estas cifras mensuales son estimaciones derivadas del historial compatible/)).toBeVisible();
  await page.getByRole('button', { name: 'Ver movimientos' }).click();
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
  await expect(page.getByRole('heading', { name: 'Asuntos que necesitan atención' })).toBeVisible();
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
  await expect(page.getByRole('heading', { name: 'Próximos compromisos y previsión' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'El servicio de planificación no está disponible.' })).toBeVisible();
  await expect(page.getByText('Hay movimientos sintéticos sin categoría en el periodo. No se aplican categorías automáticamente.')).toBeVisible();
  await expect(page.getByText('Motivo de prioridad: Prioridad informativa en el fixture sintético.')).toBeVisible();
});