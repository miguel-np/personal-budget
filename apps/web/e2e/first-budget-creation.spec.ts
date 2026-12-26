import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

for (const width of [320, 768, 1280]) {
for (const colorScheme of ['light', 'dark'] as const) {
test('creates a first budget only after explicit review: ' + width + '/' + colorScheme, async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ colorScheme });
  let created = false;
  let writes = 0;
  let reviews = 0;
  const name = 'Mi presupuesto';
  const review = { name, currency: 'EUR', reviewToken: 'r'.repeat(64) };
  await page.route('**/api/v1/budgets', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: created
      ? { data: [{ key: 'a'.repeat(64), name, active: true }], movementContext: 'b'.repeat(64) }
      : { data: [] } });
    writes += 1;
    expect(route.request().postDataJSON()).toEqual({ name, reviewToken: review.reviewToken, confirmed: true });
    created = true;
    return route.fulfill({ status: 201, json: { data: { key: 'a'.repeat(64), name, active: true }, movementContext: 'b'.repeat(64) } });
  });
  await page.route('**/api/v1/budgets/preview', async route => {
    reviews += 1;
    expect(route.request().postDataJSON()).toEqual({ name });
    await route.fulfill({ json: { data: review } });
  });
  await page.route('**/api/v1/preferences/app', route => route.fulfill({ json: { data: {
    theme: 'system', locale: 'es-ES', setupCompleted: false, analysisHistoryMonths: 12,
  } } }));
  await page.goto('/setup');
  await page.getByLabel('Nombre del presupuesto').fill(name);
  await page.getByRole('button', { name: 'Revisar creación' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Revisa tu nuevo presupuesto' })).toBeVisible();
  await expect(page.getByText('EUR', { exact: true })).toBeVisible();
  expect(reviews).toBe(1);
  expect(writes).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await expect(page.getByRole('heading', { name: 'Revisa tu nuevo presupuesto' })).toBeFocused();
  await page.getByRole('button', { name: 'Crear presupuesto' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Bienvenido a Personal Budget' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tu primer resumen' })).toBeVisible();
  expect(writes).toBe(1);
});
}
}

test('a pending marker blocks opening even if the inventory has an active budget', async ({ page }) => {
  let writes = 0;
  await page.route('**/api/v1/budgets', route => {
    if (route.request().method() !== 'GET') writes += 1;
    return route.fulfill({ json: { creationPending: true, data: [{ key: 'a'.repeat(64), name: 'Encontrado', active: true }], movementContext: 'b'.repeat(64) } });
  });
  await page.goto('/setup');
  await expect(page.getByRole('button', { name: 'Consultar estado' })).toBeVisible();
  await page.getByRole('button', { name: 'Consultar estado' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Consultar estado' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Crear presupuesto' })).toHaveCount(0);
  expect(writes).toBe(0);
  await expect(page.getByRole('button', { name: 'Consultar estado' })).toBeFocused();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Consultar estado' })).toBeVisible();
});

for (const status of [502, 201]) {
  test('an uncertain result never permits repeat creation: ' + status, async ({ page }) => {
    let writes = 0;
    await page.route('**/api/v1/budgets', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { data: writes
        ? [{ key: 'a'.repeat(64), name: 'Mi presupuesto', active: true }] : [] } });
      writes += 1;
      return route.fulfill({ status, json: status === 502
        ? { error: { code: 'BUDGET_CREATION_UNCERTAIN' } }
        : { data: { key: 'invalid', name: 'Mi presupuesto', active: true } } });
    });
    await page.route('**/api/v1/budgets/preview', route => route.fulfill({ json: {
      data: { name: 'Mi presupuesto', currency: 'EUR', reviewToken: 'r'.repeat(64) },
    } }));
    await page.goto('/setup');
    await page.getByLabel('Nombre del presupuesto').fill('Mi presupuesto');
    await page.getByRole('button', { name: 'Revisar creación' }).press('Enter');
    await page.getByRole('button', { name: 'Crear presupuesto' }).press('Enter');
    await expect(page.getByRole('button', { name: 'Consultar estado' })).toBeVisible();
    await page.getByRole('button', { name: 'Consultar estado' }).press('Enter');
    await expect(page.getByRole('button', { name: 'Consultar estado' })).toBeVisible();
    expect(writes).toBe(1);
    await expect(page.getByRole('button', { name: 'Crear presupuesto' })).toHaveCount(0);
  });
}


test('unavailable review is recoverable without a creation request', async ({ page }) => {
  let writes = 0;
  await page.route('**/api/v1/budgets', route => {
    if (route.request().method() !== 'GET') writes += 1;
    return route.fulfill({ json: { data: [] } });
  });
  await page.route('**/api/v1/budgets/preview', route =>
    route.fulfill({ status: 503, json: { error: { code: 'BUDGET_CREATION_UNAVAILABLE' } } }));
  await page.goto('/setup');
  await page.getByLabel('Nombre del presupuesto').fill('Mi presupuesto');
  await page.getByRole('button', { name: 'Revisar creación' }).press('Enter');
  await expect(page.getByRole('alert')).toContainText('No se pudo preparar la creación automática');
  await expect(page.getByRole('button', { name: 'Crear presupuesto' })).toHaveCount(0);
  expect(writes).toBe(0);
});
