import { expect, test } from '@playwright/test';

test('adds and edits a monetary rule in the same scale as the budget amounts', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 800 });
  const retained = { id: '39aa3e86-471f-4459-a40e-1e1ea3e54eef', categoryId: 'synthetic-food', metric: 'percent_used', threshold: 80, enabled: true };
  let saved: (typeof retained)[] = [retained];
  const writes: (typeof retained)[][] = [];
  await page.route('**/api/v1/budget-alerts**', async route => {
    const req = route.request();
    if (req.method() === 'PUT') {
      saved = req.postDataJSON().rules;
      writes.push(saved);
      return route.fulfill({ json: { data: saved } });
    }
    await route.fulfill({ json: { data: {
      month: '2026-12', evaluatedAt: '2026-12-01T10:00:00Z', currency: 'JPY', rules: saved, alerts: [],
      categories: [{ categoryId: 'synthetic-food', categoryName: 'Alimentación sintética', budgetedMinor: 50000, spentMinor: 20000, state: 'budgeted' }],
      warnings: [],
    } } });
  });
  await page.goto('/budgets');
  const panel = page.locator('article.planning-panel').filter({ has: page.getByRole('heading', { name: 'Alertas presupuestarias locales' }) });
  await panel.getByLabel('Categoría').selectOption('synthetic-food');
  await panel.getByLabel('Qué medir').selectOption('remaining_minor');
  const amount = panel.getByLabel('Umbral (JPY)');
  const add = panel.getByRole('button', { name: 'Añadir regla' });
  for (const invalid of ['', '1e', '12,345']) {
    await amount.fill(invalid);
    await add.press('Enter');
    await expect(panel.getByRole('alert')).toContainText('Introduce un importe válido con un máximo de dos decimales.');
    await expect(panel.getByRole('heading', { name: 'Reglas configuradas (1)' })).toBeVisible();
  }
  expect(writes).toEqual([]);

  await amount.fill('100');
  await add.press('Enter');
  const save = panel.getByRole('button', { name: 'Guardar reglas' });
  async function saveAndReload(): Promise<void> {
    await expect(save).toBeEnabled();
    await Promise.all([
      page.waitForResponse(response => response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/v1/budget-alerts' && response.ok()),
      save.press('Enter'),
    ]);
    await expect(save).toBeEnabled();
  }
  await saveAndReload();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject([retained, { metric: 'remaining_minor', threshold: 10000 }]);
  const rule = panel.locator('.comparison-row').filter({ hasText: 'Importe restante' });
  await expect(rule).toContainText(/100\s*(JPY|¥)/u);
  const edit = rule.getByRole('button', { name: 'Editar' });
  await expect(edit).toBeEnabled();
  await edit.press('Enter');
  await expect(amount).toHaveValue('100');
  await amount.fill('12,34');
  await panel.getByRole('button', { name: 'Actualizar regla' }).press('Enter');
  await saveAndReload();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toMatchObject([retained, { metric: 'remaining_minor', threshold: 1234 }]);
  await expect(edit).toBeEnabled();
  await edit.press('Enter');
  await expect(amount).toHaveValue('12.34');
  await amount.fill('0');
  await panel.getByRole('button', { name: 'Actualizar regla' }).press('Enter');
  await saveAndReload();
  await expect.poll(() => writes.length).toBe(3);
  expect(writes[2]).toMatchObject([retained, { metric: 'remaining_minor', threshold: 0 }]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
