import { expect, test, type Page } from '@playwright/test';
import { confirmationId, model, openHybrid } from './fixtures/hybrid-analysis.js';

const fixture = 'http://127.0.0.1:3000';
const oldScope = { mode: 'all', label: 'Ámbito anterior', accountNames: ['Cuenta sintética anterior'], accountIds: ['a'] };
const newScope = { mode: 'selected', label: 'Ámbito actualizado', accountNames: ['Cuenta sintética secundaria'], accountIds: ['b'] };
const plan = { version: 1, operations: ['spending'] };
const scopeNotice = 'Cambió el ámbito del cálculo. Vuelve a revisar las cuentas, las fechas y la divisa antes de calcular.';

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}

async function saveScope(page: Page, selected = true) {
  await page.getByLabel(selected ? 'Seleccionar cuentas' : 'Todas las cuentas abiertas').check();
  if (selected) {
    await page.getByRole('group', { name: 'Cuentas seleccionadas para análisis' }).getByRole('checkbox', { name: 'Cuenta sintética secundaria' }).check();
  }
  await page.getByRole('button', { name: 'Guardar ámbito' }).click();
  await expect(page.locator('.account-scope-panel')).toContainText(selected ? 'Cuentas seleccionadas: Cuenta sintética secundaria' : 'Todas las cuentas abiertas');
  await expect(page.getByText('Ámbito de análisis guardado localmente.', { exact: true })).toBeVisible();
}

function controls(page: Page) {
  const panel = page.locator('.assistant-hybrid');
  return {
    panel,
    view: panel.getByRole('button', { name: 'Ver contenido antes de enviar' }),
    send: panel.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }),
    review: panel.getByRole('button', { name: 'Revisar cuentas y fechas' }),
    confirm: panel.getByRole('button', { name: 'Confirmar y calcular en local' }),
    recipe: panel.getByText('Operaciones propuestas por OpenAI', { exact: true }),
    month: panel.getByLabel('Mes de cálculo local'),
    evidence: panel.getByRole('region', { name: 'Evidencia financiera' }),
  };
}

test('saving another account scope does not discard or resend the public preview and pending recipe', async ({ page }) => {
  const calls: Record<string, unknown>[] = [];
  const began = deferred();
  const gate = deferred();
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    calls.push(body);
    if (!body.confirmed) return route.fulfill({ json: { preview: { model, input: 'Prepare a generic spending analysis.' }, confirmationId } });
    began.resolve();
    await gate.promise;
    await route.fulfill({ json: { plan } }).catch(() => undefined);
  });
  const localCalls: object[] = [];
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    localCalls.push(route.request().postDataJSON());
    await route.fulfill({ status: 500, json: {} });
  });
  try {
    await openHybrid(page);
    const c = controls(page);
    await c.view.press('Enter');
    await expect(c.send).toBeVisible();
    await saveScope(page);
    await expect(c.send).toBeVisible();
    await expect(c.panel.getByText('Contenido para https://api.openai.com/v1/responses')).toBeVisible();
    expect(calls).toEqual([{ provider: 'openai', model, goal: 'spending', confirmed: false }]);
    await c.send.press('Enter');
    await began.promise;
    await saveScope(page, false);
    await expect(c.panel.getByText('Operación en curso.', { exact: true })).toBeVisible();
    const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
    await question.focus();
    gate.resolve();
    await expect(c.recipe).toBeVisible();
    await expect(question).toBeFocused();
    expect(calls).toEqual([
      { provider: 'openai', model, goal: 'spending', confirmed: false },
      { provider: 'openai', model, goal: 'spending', confirmed: true, confirmationId },
    ]);
    expect(localCalls).toEqual([]);
  } finally { gate.resolve(); }
});

test('saving scope invalidates local reviews, aborts late local calculations and removes old results without losing the public recipe', async ({ page }) => {
  const publicCalls: object[] = [];
  const localCalls: Record<string, unknown>[] = [];
  const began = deferred();
  const gate = deferred();
  const released = deferred();
  let selected = false;
  let delay = true;
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    publicCalls.push(body);
    await route.fulfill({ json: body.confirmed ? { plan } : { preview: { model, input: 'Public example' }, confirmationId } });
  });
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    const body = route.request().postDataJSON();
    localCalls.push(body);
    const accountScope = selected ? newScope : oldScope;
    const revision = (selected ? 'b' : 'a').repeat(64);
    if (!body.confirmed) return route.fulfill({ json: { localPreview: { accountScope, currency: 'EUR', revision } } });
    const waiting = delay;
    delay = false;
    if (waiting) { began.resolve(); await gate.promise; }
    await route.fulfill({ json: { data: { accountScope, evidence: {
      currency: 'EUR', period: { startDate: body.startDate, endDate: body.endDate, temporalStatus: 'ended' },
      coverage: { nonTransferCount: 1, excludedTransferCount: 0, unconvertedCount: 0 },
      metrics: [{ operation: 'spending', expenseMinor: waiting ? 99999 : 12500 }],
    } } } }).catch(() => undefined);
    if (waiting) released.resolve();
  });
  try {
    await openHybrid(page);
    const c = controls(page);
    await c.view.press('Enter');
    await c.send.press('Enter');
    await expect(c.recipe).toBeVisible();
    await c.month.fill('2026-11');
    await c.review.press('Enter');
    await expect(c.confirm).toBeVisible();
    await expect(c.panel.getByLabel('Alcance del cálculo local')).toContainText('Cuenta sintética anterior');

    await saveScope(page);
    selected = true;
    await expect(c.recipe).toBeVisible();
    await expect(c.month).toHaveValue('2026-11');
    await expect(c.panel.getByText(scopeNotice, { exact: true })).toBeVisible();
    await expect(c.confirm).toHaveCount(0);
    await expect(c.panel.getByLabel('Alcance del cálculo local')).toHaveCount(0);
    expect(localCalls).toHaveLength(1);
    await c.review.press('Enter');
    await expect(c.panel.getByLabel('Alcance del cálculo local')).toContainText('Cuenta sintética secundaria');
    await c.confirm.press('Enter');
    await began.promise;
    const cancelled = page.waitForEvent('requestfailed', { predicate: request => request.url().endsWith('/api/v1/assistant/apply-plan') });
    await saveScope(page, false);
    selected = false;
    await cancelled;
    await expect(c.review).toBeEnabled();
    await expect(c.recipe).toBeVisible();
    const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
    await question.focus();
    gate.resolve();
    await released.promise;
    await expect(question).toBeFocused();
    await expect(c.evidence).toHaveCount(0);
    expect(localCalls).toHaveLength(3);

    await c.review.press('Enter');
    await expect(c.confirm).toBeVisible();
    await c.confirm.press('Enter');
    await expect(c.evidence).toContainText(/125,00\s*€/u);
    await saveScope(page);
    await expect(c.evidence).toHaveCount(0);
    await expect(c.recipe).toBeVisible();
    await expect(c.month).toHaveValue('2026-11');
    await expect(c.confirm).toHaveCount(0);
    await expect(c.review).toBeEnabled();
    expect(localCalls.map(call => ({ confirmed: call.confirmed, revision: call.revision, startDate: call.startDate }))).toEqual([
      { confirmed: false, revision: undefined, startDate: '2026-11-01' },
      { confirmed: false, revision: undefined, startDate: '2026-11-01' },
      { confirmed: true, revision: 'b'.repeat(64), startDate: '2026-11-01' },
      { confirmed: false, revision: undefined, startDate: '2026-11-01' },
      { confirmed: true, revision: 'a'.repeat(64), startDate: '2026-11-01' },
    ]);
    expect(publicCalls).toEqual([
      { provider: 'openai', model, goal: 'spending', confirmed: false },
      { provider: 'openai', model, goal: 'spending', confirmed: true, confirmationId },
    ]);
  } finally { gate.resolve(); }
});

test('account scope changes preserve a local template but require another local review', async ({ page }) => {
  const publicCalls: object[] = [];
  const localCalls: object[] = [];
  await page.route('**/api/v1/assistant/plan', async route => {
    publicCalls.push(route.request().postDataJSON());
    await route.fulfill({ status: 500, json: {} });
  });
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    localCalls.push(route.request().postDataJSON());
    await route.fulfill({ json: { localPreview: { accountScope: oldScope, currency: 'EUR', revision: 'a'.repeat(64) } } });
  });
  await openHybrid(page);
  const c = controls(page);
  await c.panel.getByRole('button', { name: 'Usar una plantilla local', exact: true }).press('Enter');
  await c.month.fill('2026-11');
  await c.review.press('Enter');
  await expect(c.confirm).toBeVisible();
  await saveScope(page);
  await expect(c.panel.getByText('Plantilla de Personal Budget', { exact: true })).toBeVisible();
  await expect(c.month).toHaveValue('2026-11');
  await expect(c.confirm).toHaveCount(0);
  await expect(c.review).toBeEnabled();
  expect(localCalls).toHaveLength(1);
  expect(publicCalls).toEqual([]);
});

test('changing the selected provider discards its public recipe and local authorization', async ({ page }) => {
  const calls: object[] = [];
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    calls.push(body);
    await route.fulfill({ json: body.confirmed ? { plan } : { preview: { model, input: 'Public example' }, confirmationId } });
  });
  await page.route('**/api/v1/assistant/apply-plan', route => route.fulfill({
    json: { localPreview: { accountScope: oldScope, currency: 'EUR', revision: 'a'.repeat(64) } },
  }));
  await openHybrid(page);
  const c = controls(page);
  await c.view.press('Enter');
  await c.send.press('Enter');
  await c.review.press('Enter');
  await expect(c.confirm).toBeVisible();
  await page.getByLabel('Proveedor de IA').selectOption('');
  await expect(c.panel).toHaveCount(0);
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await page.getByLabel('Modelo').selectOption(model);
  await c.panel.getByText('Preparar un plan público con OpenAI o usar una plantilla local', { exact: true }).click();
  await expect(c.view).toBeVisible();
  await expect(c.recipe).toHaveCount(0);
  await expect(c.confirm).toHaveCount(0);
  expect(calls).toEqual([
    { provider: 'openai', model, goal: 'spending', confirmed: false },
    { provider: 'openai', model, goal: 'spending', confirmed: true, confirmationId },
  ]);
});
