import { expect, test } from '@playwright/test';

const timingRule = { id: 'test', categoryId: 'test', metric: 'remaining_minor', threshold: 1, enabled: true };
const timingCategory = { categoryId: 'test', categoryName: 'Prueba', budgetedMinor: 50_000, spentMinor: 50_000, netSpentMinor: 50_000, netPercentUsed: 100, availableMinor: 0, state: 'budgeted', hidden: false };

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
      categories: [{ categoryId: 'synthetic-food', categoryName: 'Alimentación sintética', budgetedMinor: 50000, spentMinor: 20000, netSpentMinor: 20000, netPercentUsed: 40, availableMinor: 30000, state: 'budgeted' }],
      warnings: [],
    } } });
  });
  await page.route('**/api/v1/preferences/currency', async route => {
    const response = await route.fetch();
    const payload = await response.json(); payload.data.budgetCurrency = 'JPY';
    await route.fulfill({ response, json: payload });
  });
  await page.route(url => /^\/api\/v1\/budgets\/\d{4}-\d{2}$/u.test(url.pathname), async route => {
    const response = await route.fetch();
    const payload = await response.json(); payload.data.currency = 'JPY';
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/budgets?month=2026-12');
  await expect(page.getByLabel('Mes del presupuesto')).toHaveValue('2026-12');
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

test('budget alerts never expose a different month during loading, failure or a late response', async ({ page }) => {
  let releaseOld = () => {};
  let releaseFailure = () => {};
  let finishOld = () => {};
  const oldFinished = new Promise<void>(resolve => { finishOld = resolve; });
  const old = new Promise<void>(resolve => { releaseOld = resolve; });
  const failure = new Promise<void>(resolve => { releaseFailure = resolve; });
  await page.route('**/api/v1/budget-alerts?month=*', async route => {
    const month = new URL(route.request().url()).searchParams.get('month');
    if (month === '2026-02') await old;
    if (month === '2026-04') {
      await failure;
      await route.fulfill({ status: 503, json: { error: { message: 'No se pudo consultar abril' } } });
      return;
    }
    await route.fulfill({ json: { data: {
      month, evaluatedAt: '2026-01-01', currency: 'EUR', rules: [timingRule], categories: [timingCategory], warnings: ['Aviso sintético ' + month],
      alerts: [{ eventId: 'alert-' + month, ruleId: 'test', categoryId: 'test', categoryName: 'Prueba',
        metric: 'remaining_minor', threshold: 1, observedValue: 0, month, message: 'Detalle del aviso',
        status: 'active', currency: 'EUR' }],
    } } }).catch(() => undefined); // An obsolete request may already be aborted.
    if (month === '2026-02') finishOld();
  });
  await page.goto('/budgets?month=2026-01');
  const panel = page.getByRole('heading', { name: 'Alertas presupuestarias locales' }).locator('../..').locator('..');
  const month = page.getByLabel('Mes del presupuesto');
  await expect(panel.getByText('Aviso sintético 2026-01')).toBeVisible();
  const oldRequested = page.waitForRequest(r => r.url().endsWith('budget-alerts?month=2026-02'));
  await month.fill('2026-02');
  await oldRequested;
  await expect(panel.getByText('Consultando los avisos del mes…')).toBeVisible();
  await expect(panel.getByText('Aviso sintético 2026-01')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Silenciar periodo' })).toHaveCount(0);
  await month.fill('2026-03');
  await expect(panel.getByText('Aviso sintético 2026-03')).toBeVisible();
  releaseOld();
  await oldFinished;
  await expect(panel.getByText('Aviso sintético 2026-03')).toBeVisible();
  await expect(panel.getByText('Aviso sintético 2026-02')).toHaveCount(0);
  await month.fill('2026-04');
  await expect(panel.getByText('Aviso sintético 2026-03')).toHaveCount(0);
  releaseFailure();
  await expect(panel.getByRole('alert')).toHaveText('No se pudo consultar abril');
  await expect(panel.getByText(/^Aviso sintético/u)).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Guardar reglas' })).toHaveCount(0);
  await month.fill('2026-03');
  await expect(panel.getByText('Aviso sintético 2026-03')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Silenciar periodo' })).toBeEnabled();
});

for (const method of ['PUT', 'PATCH'] as const) {
  test('keeps the month fixed during an explicit alert ' + method + ' and its refresh', async ({ page }) => {
    let finishWrite = () => {};
    let finishReload = () => {};
    const write = new Promise<void>(resolve => { finishWrite = resolve; });
    const reload = new Promise<void>(resolve => { finishReload = resolve; });
    const reads: string[] = [];
    let writes = 0;
    await page.route('**/api/v1/budget-alerts**', async route => {
      const req = route.request();
      if (req.method() === method) {
        writes++;
        await write;
        return route.fulfill({ json: { data: [] } });
      }
      const month = new URL(req.url()).searchParams.get('month')!;
      reads.push(month);
      if (reads.length === 2) await reload;
      return route.fulfill({ json: { data: {
        month, evaluatedAt: '2026-01-01', currency: 'EUR', rules: [timingRule], categories: [timingCategory], warnings: [],
        alerts: [{ eventId: 'alert-' + month, ruleId: 'test', categoryId: 'test', categoryName: 'Prueba',
          metric: 'remaining_minor', threshold: 1, observedValue: 0, month, message: 'Detalle del aviso',
          status: 'active', currency: 'EUR' }],
      } } });
    });
    await page.goto('/budgets?month=2026-01');
    const month = page.getByLabel('Mes del presupuesto');
    const action = page.getByRole('button', { name: method === 'PUT' ? 'Guardar reglas' : 'Silenciar periodo' });
    await action.press('Enter');
    await expect.poll(() => writes).toBe(1);
    await expect(month).toBeDisabled();
    await expect(month).toHaveAccessibleDescription(/Espera a que termine el cambio en los avisos/u);
    expect(reads).toEqual(['2026-01']);
    finishWrite();
    await expect.poll(() => reads.length).toBe(2);
    await expect(month).toBeDisabled();
    finishReload();
    await expect(month).toBeEnabled();
    await month.fill('2026-02');
    await expect.poll(() => reads).toEqual(['2026-01', '2026-01', '2026-02']);
    expect(writes).toBe(1);
  });
}

test('preserves local rule drafts and the threshold being edited when deciding alerts', async ({ page }) => {
  const month = '2026-10';
  const rule = { id: '39aa3e86-471f-4459-a40e-1e1ea3e54eef', categoryId: 'active', metric: 'percent_used', threshold: 80, enabled: true };
  const decisions: string[] = [];
  let ruleWrites = 0;
  await page.route('**/api/v1/budget-alerts**', async route => {
    const request = route.request();
    if (request.method() === 'PUT') { ruleWrites++; return route.fulfill({ json: { data: [rule] } }); }
    if (request.method() === 'PATCH') {
      decisions.push(request.postDataJSON().status);
      return route.fulfill({ json: { data: null } });
    }
    return route.fulfill({ json: { data: {
      month, evaluatedAt: '2026-10-30', currency: 'EUR', warnings: [], rules: [rule],
      categories: [{ categoryId: 'active', categoryName: 'Activa', hidden: false, state: 'budgeted', budgetedMinor: 10000, spentMinor: 9000, netSpentMinor: 9000, netPercentUsed: 90, availableMinor: 1000 },
        { categoryId: 'other', categoryName: 'Otra', hidden: false, state: 'budgeted', budgetedMinor: 10000, spentMinor: 0, netSpentMinor: 0, netPercentUsed: 0, availableMinor: 10000 }],
      alerts: decisions.length < 2 ? [{ ...rule, eventId: 'synthetic', ruleId: rule.id, categoryName: 'Activa',
        observedValue: 90, month, message: 'Detalle del aviso', status: 'active', currency: 'EUR' }] : [],
    } } });
  });
  await page.goto('/budgets?month=' + month);
  const panel = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Alertas presupuestarias locales' }) });
  await panel.getByLabel('Categoría').selectOption('other');
  await panel.getByRole('button', { name: 'Añadir regla' }).press('Enter');
  const otherRule = panel.locator('.comparison-row').filter({ has: page.getByText('Otra', { exact: true }) });
  await otherRule.getByRole('button', { name: 'Editar' }).press('Enter');
  const threshold = panel.getByLabel('Umbral (%)');
  await threshold.fill('93');
  for (const [action, message] of [
    ['Posponer 7 días', 'Aviso pospuesto siete días.'],
    ['Silenciar periodo', 'Aviso silenciado para este periodo.'],
  ] as const) {
    await panel.getByRole('button', { name: action }).press('Enter');
    await expect(panel.getByText(message)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Guardar reglas' })).toBeEnabled();
    await expect(panel.getByRole('heading', { name: 'Reglas configuradas (2)' })).toBeVisible();
    await expect(threshold).toHaveValue('93');
  }
  await panel.getByRole('button', { name: 'Actualizar regla' }).press('Enter');
  await expect(otherRule).toContainText('93 %');
  expect(decisions).toEqual(['snoozed', 'dismissed']);
  expect(ruleWrites).toBe(0);
});

test('shows historical category amounts and marks their saved rules as inactive', async ({ page }) => {
  const month = '2026-10';
  const historical = { categoryId: 'old-food', categoryName: 'Alimentación histórica', groupId: 'old', groupName: 'Grupo oculto',
    isIncome: false, hidden: true, budgetedMinor: 1200, spentMinor: null, availableMinor: 0, percentUsed: null, carryover: null, state: 'budgeted' };
  await page.route(url => url.pathname === '/api/v1/budgets/' + month, async route => {
    const response = await route.fetch();
    const payload = await response.json();
    expect(new URL(route.request().url()).searchParams.get('includeHidden')).toBe('true');
    payload.data.categories.push(historical);
    await route.fulfill({ response, json: payload });
  });
  await page.route('**/api/v1/budget-alerts?month=' + month, route => route.fulfill({ json: { data: {
    month, evaluatedAt: '2026-10-30', currency: 'EUR', warnings: [], alerts: [], categories: [historical],
    rules: [{ id: '39aa3e86-471f-4459-a40e-1e1ea3e54eef', categoryId: historical.categoryId,
      enabled: true, metric: 'percent_used', threshold: 80 }],
  } } }));
  await page.goto('/budgets?month=' + month);
  const history = page.getByText('Categorías históricas (1)', { exact: true });
  await history.press('Enter');
  const row = page.getByRole('region', { name: /Presupuestos de categorías históricas/ })
    .getByRole('row', { name: /Alimentación histórica/ });
  await expect(row.getByRole('cell').nth(0)).toHaveText(/0,00\s*€/u);
  await expect(row.getByRole('cell').nth(1)).toHaveText(/12,00\s*€/u);
  await expect(row.getByRole('cell').nth(2)).toHaveText('Desconocido');
  await expect(row.getByRole('button')).toHaveCount(0);
  await expect(page.getByText('No se evalúa mientras la categoría o su grupo estén ocultos.')).toBeVisible();
  await expect(page.getByLabel('Categoría', { exact: true }).getByRole('option', { name: 'Alimentación histórica', includeHidden: true })).toHaveCount(0);
});
