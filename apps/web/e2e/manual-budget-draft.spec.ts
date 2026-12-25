import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const a = 'a'.repeat(64), b = 'b'.repeat(64);
const contextFor = (key: string) => key === a ? 'c'.repeat(64) : 'd'.repeat(64);

test('manual draft returns only to the same budget, without reusing its preview', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.setViewportSize({ width: 320, height: 900 });
  let key = a;
  let unavailable = false;
  const posts: { path: string; key: string }[] = [];
  await page.route('**/api/v1/budgets', (route) => unavailable
    ? route.fulfill({ status: 503, json: { error: { message: 'No disponible' } } })
    : route.fulfill({ json: { data: [{ key, active: true, name: 'Presupuesto idéntico' }], movementContext: contextFor(key) } }));
  await page.route('**/api/v1/import/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    posts.push({ path, key: route.request().postDataJSON().expectedBudgetKey });
    if (path.endsWith('/commit')) return route.fulfill({ status: 409, json: { error: { code: 'IMPORT_BUDGET_CHANGED' } } });
    return route.continue();
  });
  await page.goto('/movements');
  await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
  const form = page.locator('form.tool-panel').filter({ has: page.getByRole('combobox', { name: 'Cuenta destino', exact: true }) });
  const concept = form.getByRole('textbox', { name: 'Concepto', exact: true });
  const preview = form.getByRole('button', { name: 'Previsualizar', exact: true });
  await concept.fill('Borrador sintético');
  await form.getByRole('textbox', { name: /^Importe/ }).fill('-12,50');
  await preview.press('Enter');
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]?.key).toBe(a);
  await page.getByRole('link', { name: 'Personal Budget, ir al resumen' }).press('Enter');
  unavailable = true;
  await page.goBack();
  await expect(page.getByText('No se pudo comprobar el presupuesto.', { exact: false })).toBeVisible();
  await expect(concept).toHaveCount(0);
  expect(posts).toHaveLength(1);
  unavailable = false;
  await page.getByRole('button', { name: 'Reintentar', exact: true }).press('Enter');
  await expect(concept).toHaveValue('Borrador sintético');
  await expect(preview).toBeEnabled();
  expect(posts).toHaveLength(1);
  key = b;
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect(page.getByText('El presupuesto activo cambió.', { exact: false })).toBeVisible();
  await expect(concept).toHaveCount(0);
  expect(posts).toHaveLength(1);
  await page.getByRole('button', { name: 'Recargar aplicación' }).press('Enter');
  await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
  await expect(concept).toHaveValue('');
  await concept.fill('Otro borrador sintético');
  await form.getByRole('textbox', { name: /^Importe/ }).fill('-12,50');
  await preview.press('Enter');
  await form.getByRole('button', { name: /Confirmar/ }).press('Enter');
  await expect(concept).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Recargar aplicación' })).toBeVisible();
  expect(posts.map((entry) => entry.key)).toEqual([a, b, b]);
  const state = await (await request.get(fixture + '/__test__/state')).json();
  expect(state.transactionWrites).toBe(0);
  expect(state.commitCount).toBe(0);
});

test('do not offer another preview after remount during an admitted commit', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/api/v1/budgets', (route) => route.fulfill({ json: { data: [{ key: a, active: true }], movementContext: contextFor(a) } }));
  let started = 0;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  await page.route('**/api/v1/import/commit', async (route) => {
    started += 1;
    await gate;
    await route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: false } } });
  });
  try {
    await page.goto('/movements');
    await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
    await page.getByRole('textbox', { name: 'Concepto', exact: true }).fill('Borrador sintético');
    await page.getByRole('textbox', { name: /^Importe/ }).fill('-12,50');
    const preview = page.getByRole('button', { name: 'Previsualizar', exact: true });
    await preview.press('Enter');
    await page.getByRole('button', { name: 'Confirmar y registrar' }).press('Enter');
    await expect.poll(() => started).toBe(1);
    await page.getByRole('link', { name: 'Personal Budget, ir al resumen' }).press('Enter');
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    await expect(page.getByRole('textbox', { name: 'Concepto', exact: true })).toHaveValue('Borrador sintético');
    await expect(preview).toBeDisabled({ timeout: 5000 });
    expect(started).toBe(1);
    finish();
    await expect(page.getByText('Movimiento confirmado:', { exact: false })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Concepto', exact: true })).toHaveValue('');
  } finally { finish(); }
});

test('late A response does not lock or replace the reloaded B draft; uncertain B write requires deliberate recovery', async ({ context, page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.setViewportSize({ width: 320, height: 640 });
  let key = a;
  const submitted: string[] = [];
  let rejectB = true;
  let releaseA!: () => void;
  const gate = new Promise<void>((resolve) => { releaseA = resolve; });
  await context.route('**/api/v1/budgets', (route) => route.fulfill({ json: { data: [{ key, active: true, name: 'Mismo nombre' }], movementContext: contextFor(key) } }));
  await context.route('**/api/v1/import/commit', async (route) => {
    const expected = route.request().postDataJSON().expectedBudgetKey;
    submitted.push(expected);
    if (expected === a) {
      await gate;
      return route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: false } } });
    }
    if (rejectB) {
      rejectB = false;
      return route.fulfill({ status: 400, json: { error: { message: 'La cuenta no está disponible.' } } });
    }
    return route.fulfill({ status: 503, json: { error: { code: 'UPSTREAM_FAILURE' } } });
  });
  const aConcept = page.getByRole('textbox', { name: 'Concepto', exact: true });
  const aPreview = page.getByRole('button', { name: 'Previsualizar', exact: true });
  const aConfirm = page.getByRole('button', { name: 'Confirmar y registrar' });
  const other = await context.newPage();
  const concept = other.getByRole('textbox', { name: 'Concepto', exact: true });
  const amount = other.getByRole('textbox', { name: /^Importe/ });
  const preview = other.getByRole('button', { name: 'Previsualizar', exact: true });
  const confirm = other.getByRole('button', { name: 'Confirmar y registrar' });
  try {
    await other.goto('/movements');
    await expect(other.locator('.transactions-table')).toBeVisible();
    await page.goto('/movements');
    await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
    await aConcept.fill('Gasto A');
    await page.getByRole('textbox', { name: /^Importe/ }).fill('-13,50');
    await aPreview.press('Enter');
    await aConfirm.press('Enter');
    await expect.poll(() => submitted).toEqual([a]);
    key = b;
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await expect(page.getByText('El presupuesto activo cambió.', { exact: false })).toBeVisible();
    await expect(aConcept).toHaveCount(0);

    // Keep A's old request alive in its own tab; B must explicitly reload
    // its original A view before a new B draft may be admitted.
    await other.bringToFront();
    await other.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
    await expect(other.getByText('El presupuesto activo cambió.', { exact: false })).toBeVisible();
    await expect(concept).toHaveCount(0);
    await other.getByRole('button', { name: 'Recargar aplicación' }).press('Enter');
    await other.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
    await expect(concept).toHaveValue('');
    await expect(preview).toBeEnabled();
    await concept.fill('Gasto B');
    const aFinished = page.waitForResponse((response) =>
      response.url().endsWith('/api/v1/import/commit') && response.status() === 200);
    releaseA();
    await aFinished;
    await expect(concept).toHaveValue('Gasto B');
    await expect(other.getByText('Movimiento confirmado:', { exact: false })).toHaveCount(0);
    await expect(page.getByText('Movimiento confirmado:', { exact: false })).toHaveCount(0);
    await amount.fill('-17,50');
    await preview.press('Enter');
    await confirm.press('Enter');
    await expect(other.getByText('La cuenta no está disponible.', { exact: true })).toBeVisible();
    await expect(concept).toHaveValue('Gasto B');
    await expect(preview).toBeEnabled();
    await expect(confirm).toBeEnabled();
    await confirm.press('Enter');
    await expect(other.getByText('No se pudo confirmar si se guardó el movimiento.', { exact: false })).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await expect(preview).toBeDisabled();
    await expect(concept).toHaveValue('Gasto B');
    await other.getByRole('button', { name: 'Descartar borrador tras revisar los movimientos' }).press('Enter');
    await expect(concept).toHaveValue('');
    expect(submitted).toEqual([a, b, b]);
    expect((await (await request.get(fixture + '/__test__/state')).json()).commitCount).toBe(0);
  } finally { releaseA(); await other.close(); }
});

test('two tabs: changing the active budget in Settings cannot restore an older draft or preview', async ({ context, page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.setViewportSize({ width: 320, height: 640 });
  let activeKey = a;
  const switches: string[] = [];
  const imports: { phase: string; key: string }[] = [];
  const budgets = [{ key: a, name: 'Presupuesto habitual' }, { key: b, name: 'Presupuesto alternativo' }];
  await context.route('**/api/v1/budgets', (route) => route.fulfill({ json: {
    data: budgets.map((budget) => ({ ...budget, active: budget.key === activeKey })), movementContext: contextFor(activeKey),
  } }));
  await context.route('**/api/v1/budgets/active', (route) => {
    const key = route.request().postDataJSON().key;
    const selected = budgets.find((budget) => budget.key === key);
    if (!selected) return route.fulfill({ status: 400, json: { error: { code: 'INVALID_BUDGET_SELECTION' } } });
    activeKey = selected.key;
    switches.push(key);
    return route.fulfill({ json: { data: { ...selected, active: true } } });
  });
  await context.route('**/api/v1/import/**', (route) => {
    const key = route.request().postDataJSON().expectedBudgetKey;
    imports.push({ phase: new URL(route.request().url()).pathname.split('/').pop()!, key });
    if (key !== activeKey) return route.fulfill({ status: 409, json: { error: { code: 'IMPORT_BUDGET_CHANGED' } } });
    return route.continue();
  });
  const settings = await context.newPage();
  const summary = page.getByRole('link', { name: 'Personal Budget, ir al resumen' });
  const concept = page.getByRole('textbox', { name: 'Concepto', exact: true });
  const amount = page.getByRole('textbox', { name: /^Importe/ });
  const preview = page.getByRole('button', { name: 'Previsualizar', exact: true });
  const confirm = page.getByRole('button', { name: 'Confirmar y registrar' });
  async function leaveForSummary() {
    await summary.press('Enter');
    await expect(page).toHaveURL(/\/$/);
  }
  try {
    await page.goto('/movements');
    await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
    await concept.fill('Borrador solo de A');
    await amount.fill('-16,25');
    await preview.press('Enter');
    await expect(confirm).toBeVisible();

    await leaveForSummary();
    await page.goBack();
    await expect(concept).toHaveValue('Borrador solo de A');
    await expect(confirm).toHaveCount(0);
    await preview.press('Enter');
    await expect(confirm).toBeVisible();

    await leaveForSummary();
    await settings.goto('/settings');
    const budget = settings.getByRole('article', { name: 'Presupuesto local activo' });
    await budget.getByRole('combobox', { name: 'Presupuesto disponible' }).selectOption(b);
    await budget.getByRole('button', { name: 'Cambiar presupuesto activo' }).press('Enter');
    await expect(budget.getByText('Activo:', { exact: false })).toContainText('Presupuesto alternativo');

    await page.bringToFront();
    await page.goBack();
    await expect(page.getByText('El presupuesto activo cambió.', { exact: false })).toBeVisible();
    await expect(concept).toHaveCount(0);
    await expect(confirm).toHaveCount(0);
    await page.getByRole('button', { name: 'Recargar aplicación' }).press('Enter');
    await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
    await expect(concept).toHaveValue('');
    await expect(amount).toHaveValue('');
    await expect(confirm).toHaveCount(0);
    expect(switches).toEqual([b]);
    expect(imports).toEqual([{ phase: 'preview', key: a }, { phase: 'preview', key: a }]);
    expect((await (await request.get(fixture + '/__test__/state')).json()).commitCount).toBe(0);
  } finally { await settings.close(); }
});

test('rejection after remount restores draft but never its earlier confirmed review', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.route('**/api/v1/budgets', (route) => route.fulfill({ json: { data: [{ key: a, active: true }], movementContext: contextFor(a) } }));
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let attempts = 0;
  await page.route('**/api/v1/import/commit', async (route) => {
    attempts += 1;
    await held;
    await route.fulfill({ status: 400, json: { error: { message: 'Rechazado después de volver' } } });
  });
  const concept = page.getByRole('textbox', { name: 'Concepto', exact: true });
  const preview = page.getByRole('button', { name: 'Previsualizar', exact: true });
  const confirm = page.getByRole('button', { name: 'Confirmar y registrar' });
  try {
    await page.goto('/movements');
    await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
    await concept.fill('Mantener solo los campos');
    await page.getByRole('textbox', { name: /^Importe/ }).fill('-18,50');
    await preview.press('Enter');
    await confirm.press('Enter');
    await expect.poll(() => attempts).toBe(1);
    await page.getByRole('link', { name: 'Personal Budget, ir al resumen' }).press('Enter');
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    await expect(concept).toHaveValue('Mantener solo los campos');
    await expect(preview).toBeDisabled();
    release();
    await expect(preview).toBeEnabled();
    await expect(confirm).toHaveCount(0);
    await expect(concept).toHaveValue('Mantener solo los campos');
    expect(attempts).toBe(1);
  } finally { release(); }
});
