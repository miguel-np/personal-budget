import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { confirmationId, model, openHybrid } from './fixtures/hybrid-analysis.js';

test.use({ timezoneId: 'Europe/Madrid' });
test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('confirms public planning and local calculation separately at 320px', async ({ page }) => {
  const plan = { version: 1, operations: ['trend'] };
  const publicRequests: Record<string, unknown>[] = [];
  const localRequests: Record<string, unknown>[] = [];
  const accountScope = { mode: 'selected', label: 'Cuenta sintética A', accountNames: ['Cuenta sintética A'], accountIds: ['a'] };
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    publicRequests.push(body);
    await route.fulfill({ json: body.confirmed ? { plan } : { preview: { model, input: 'Compare spending across two periods.' }, confirmationId } });
  });
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    const body = route.request().postDataJSON();
    localRequests.push(body);
    if (!body.confirmed) {
      await route.fulfill({ json: { localPreview: { accountScope, currency: 'EUR', revision: 'a'.repeat(64) } } });
    } else {
      await route.fulfill({ json: { data: { accountScope, evidence: {
        currency: 'EUR', period: { startDate: body.startDate, endDate: body.endDate, temporalStatus: 'ended' },
        coverage: { nonTransferCount: 2, excludedTransferCount: 0, unconvertedCount: 0 },
        previousPeriod: { startDate: body.previousStartDate, endDate: body.previousEndDate, temporalStatus: 'ended' },
        previousCoverage: { nonTransferCount: 2, excludedTransferCount: 0, unconvertedCount: 0 },
        metrics: [{ operation: 'trend', currentExpenseMinor: 22500, priorExpenseMinor: 10000, expenseChangeMinor: 12500 }],
      } } } });
    }
  });
  await openHybrid(page);
  await expect(page.getByRole('link', { name: 'Revisar cuentas antes de pedir el plan' })).toHaveCount(0);
  await page.getByLabel('Operación de interés').selectOption('trend');
  await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
  await expect(page.getByText('Contenido para https://api.openai.com/v1/responses')).toBeVisible();
  expect(publicRequests).toEqual([{ provider: 'openai', model, goal: 'trend', confirmed: false }]);
  expect(localRequests).toHaveLength(0);
  const send = page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' });
  await expect(send).toBeFocused();
  await expect(send).toHaveAccessibleDescription(/puede generar un coste de uso de la API de OpenAI.*en local y por separado/u);
  await send.press('Enter');
  await expect(page.getByText('Operaciones propuestas por OpenAI')).toBeVisible();
  expect(publicRequests).toEqual([publicRequests[0], { provider: 'openai', model, goal: 'trend', confirmed: true, confirmationId }]);
  expect(localRequests).toHaveLength(0);
  const review = page.getByRole('button', { name: 'Revisar cuentas y fechas' });
  await review.press('Enter');
  await expect(page.getByText('Cuenta sintética A', { exact: true })).toBeVisible();
  await expect(page.getByText('Periodo anterior', { exact: true })).toBeVisible();
  expect(localRequests[0]).toMatchObject({ confirmed: false });
  const month = page.getByLabel('Mes de cálculo local');
  await month.fill('');
  await expect(review).toBeDisabled();
  await expect(month).toHaveAttribute('aria-invalid', 'true');
  await expect(month).toHaveAccessibleDescription('Elige el mes actual o uno anterior.');
  await month.fill('2027-01');
  await expect(review).toBeDisabled();
  await expect(month).toHaveAccessibleDescription('Elige el mes actual o uno anterior.');
  expect(localRequests).toHaveLength(1);
  await month.fill('2026-11');
  await expect(review).toBeEnabled();
  await expect(month).toHaveAttribute('aria-invalid', 'false');
  await expect(month).toHaveAccessibleDescription('');
  await expect(page.getByRole('button', { name: 'Confirmar y calcular en local' })).toHaveCount(0);
  await review.press('Enter');
  const confirmLocal = page.getByRole('button', { name: 'Confirmar y calcular en local' });
  await expect(confirmLocal).toBeFocused();
  await page.keyboard.press('Enter');
  const evidence = page.getByRole('region', { name: 'Evidencia financiera' });
  await expect(evidence).toContainText('Cuenta sintética A');
  await expect(review).toBeFocused();
  await expect(evidence).toContainText('Gasto neto del periodo analizado');
  await expect(evidence).toContainText(/225,00\s*€/u);
  await expect(evidence).toContainText('Gasto neto del periodo anterior');
  await expect(evidence).toContainText(/100,00\s*€/u);
  await expect(evidence).toContainText(/125,00\s*€/u);
  await expect(evidence).toContainText('No se ajusta por el número de días.');
  expect(localRequests[2]).toMatchObject({ confirmed: true, revision: 'a'.repeat(64), startDate: '2026-11-01' });
  expect(publicRequests).toHaveLength(2);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('downloads only available local results after a confirmed calculation', async ({ page }) => {
  const availableId = 'c0c47146-c783-4066-823d-3cfa3d54b315';
  const unavailableId = 'c0c47146-c783-4066-823d-3cfa3d54b316';
  const accountScope = { mode: 'selected', label: 'Cuenta que no debe exportarse', accountNames: ['Cuenta que no debe exportarse'], accountIds: ['id-cuenta-no-exportable'] };
  const publicInput = 'Ejemplo público que no sale en el CSV';
  await page.route('**/api/v1/assistant/plan', route => route.fulfill({ json: route.request().postDataJSON().confirmed
    ? { plan: { version: 1, operations: ['spending', 'cash-flow'] } }
    : { preview: { model, input: publicInput }, confirmationId } }));
  await page.route('**/api/v1/assistant/apply-plan', route => route.fulfill({ json: route.request().postDataJSON().confirmed
    ? { data: { accountScope, evidence: {
      currency: 'EUR', calculatedAt: '2026-12-14T12:00:00Z',
      period: { startDate: '2026-11-01', endDate: '2026-11-30', temporalStatus: 'ended' },
      coverage: { nonTransferCount: 2, excludedTransferCount: 1, unconvertedCount: 0 },
      metrics: [
        { operation: 'spending', evidenceId: availableId, expenseMinor: 12500 },
        { operation: 'cash-flow', evidenceId: unavailableId, unavailable: ['cash-flow-empty-months'] },
      ],
    } } }
    : { localPreview: { accountScope, currency: 'EUR', revision: 'a'.repeat(64) } } }));
  let downloads = 0;
  page.on('download', () => { downloads += 1; });

  await openHybrid(page);
  const disclosure = page.getByText('Descargar cálculos del análisis local', { exact: true });
  await expect(disclosure).toHaveCount(0);
  await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
  await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
  const month = page.getByLabel('Mes de cálculo local');
  await month.fill('2026-11');
  await page.getByRole('button', { name: 'Revisar cuentas y fechas' }).press('Enter');
  await expect(disclosure).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirmar y calcular en local' }).press('Enter');
  await expect(disclosure).toBeVisible();
  expect(downloads).toBe(0);
  const network: string[] = [];
  page.on('request', request => { if (/^https?:/u.test(request.url())) network.push(request.url()); });
  await disclosure.press('Enter');
  const download = page.getByRole('button', { name: 'Descargar CSV de cálculos' });
  await expect(download).toHaveAccessibleDescription(/Cuentas seleccionadas.*cifras aisladas de comparaciones incompletas.*cifras privadas/u);
  const [file] = await Promise.all([page.waitForEvent('download'), download.press('Enter')]);
  const csv = await readFile(await file.path(), 'utf8');
  expect(file.suggestedFilename()).toBe('personal-budget-evidencia-2026-11-01_a_2026-11-30.csv');
  expect(csv).toContain(availableId);
  expect(csv).toContain('"125,00";"EUR";"registrado"');
  expect(csv).toContain('"2026-11-01";"2026-11-30";"No";"2";"0";"1"');
  expect(csv).not.toContain(unavailableId);
  expect(csv).toContain('"ámbito de cuentas"');
  expect(csv).toContain('"Cuentas seleccionadas"');
  expect(csv).not.toContain('Todas las cuentas abiertas');
  expect(csv).not.toContain(accountScope.label);
  expect(csv).not.toContain(accountScope.accountIds[0]);
  expect(csv).not.toContain(publicInput);
  expect(csv).not.toContain('Texto privado que no se envía');
  expect(network).toEqual([]);
  await expect(download).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await month.fill('2026-10');
  await expect(disclosure).toHaveCount(0);
});

test('cancellation and failed sends require a new explicit review before any resend', async ({ page }) => {
  const calls: boolean[] = [];
  const confirmations: unknown[] = [];
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/assistant/plan', async route => {
    const payload = route.request().postDataJSON() as { confirmed: boolean; confirmationId?: string };
    const { confirmed } = payload;
    calls.push(confirmed);
    if (confirmed) confirmations.push(payload.confirmationId);
    if (calls.length === 1 || calls.length === 5) await wait;
    if (confirmed) {
      await route.fulfill({ status: calls.length === 7 ? 409 : 502 }).catch(() => undefined);
    } else {
      await route.fulfill({ json: { preview: { model, input: 'Compare spending.' }, confirmationId } }).catch(() => undefined);
    }
  });
  await openHybrid(page);
  const review = page.getByRole('button', { name: 'Ver contenido antes de enviar' });
  const send = page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' });
  const cancel = page.getByRole('button', { name: 'Cancelar operación' });
  const status = page.getByRole('status').filter({ hasText: /cancelada|dejó de esperar/u });
  try {
    await review.press('Enter');
    await expect.poll(() => calls).toEqual([false]);
    await cancel.press('Enter');
    await expect(status).toHaveText('Vista previa cancelada. No se envió nada a OpenAI.');
    await expect(review).toBeFocused();
    await expect(send).toHaveCount(0);

    await review.press('Enter');
    await send.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: 'No se pudo obtener el plan de OpenAI' })).toContainText('revisa de nuevo el contenido');
    await expect(review).toBeFocused();
    await expect(send).toHaveCount(0);
    expect(calls).toEqual([false, false, true]);

    await review.press('Enter');
    await send.press('Enter');
    await expect.poll(() => calls).toEqual([false, false, true, false, true]);
    await expect(send).toHaveCount(0);
    await cancel.press('Enter');
    await expect(status).toHaveText('Se dejó de esperar. Si ya se envió a OpenAI, no se puede retirar.');
    await expect(review).toBeFocused();
    await expect(send).toHaveCount(0);
  } finally { release(); }

  await review.press('Enter');
  await expect(send).toBeFocused();
  await expect(send).toHaveAccessibleDescription(/puede generar un coste/u);
  expect(calls).toEqual([false, false, true, false, true, false]);
  await send.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Esta vista previa ya no es válida' })).toBeVisible();
  await expect(review).toBeFocused();
  await expect(send).toHaveCount(0);
  expect(confirmations).toEqual([confirmationId, confirmationId, confirmationId]);
  await review.press('Enter');
  await expect(send).toBeFocused();
  await page.getByLabel('Operación de interés').selectOption('trend');
  await expect(send).toHaveCount(0);
  expect(calls).toEqual([false, false, true, false, true, false, true, false]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

for (const stage of ['preview', 'send'] as const) {
  test('keeps the question focused while the public plan completes: ' + stage, async ({ page }) => {
    let release = () => {};
    const wait = new Promise<void>(resolve => { release = resolve; });
    const calls: unknown[] = [];
    await page.route('**/api/v1/assistant/plan', async route => {
      const body = route.request().postDataJSON();
      calls.push(body);
      if (body.confirmed === (stage === 'send')) await wait;
      await route.fulfill({ json: body.confirmed
        ? { plan: { version: 1, operations: ['spending'] } }
        : { preview: { model, input: 'Public example' }, confirmationId } });
    });
    const localRequests: string[] = [];
    page.on('request', request => {
      if (request.url().endsWith('/api/v1/assistant/apply-plan')) localRequests.push(request.url());
    });
    await openHybrid(page);
    await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
    try {
      if (stage === 'send') await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
      await expect(page.getByRole('button', { name: 'Cancelar operación' })).toBeVisible();
      const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
      await question.focus();
      await question.press('End');
      await page.keyboard.type(' sin salir');
      release();
      const next = stage === 'preview' ? 'Confirmar y enviar a OpenAI' : 'Revisar cuentas y fechas';
      await expect(page.getByRole('button', { name: next })).toBeEnabled();
      await expect(question).toBeFocused();
      await expect(question).toHaveValue('Texto privado que no se envía sin salir');
      const preview = { provider: 'openai', model, goal: 'spending', confirmed: false };
      expect(calls).toEqual(stage === 'preview' ? [preview] : [preview, { ...preview, confirmed: true, confirmationId }]);
      expect(localRequests).toEqual([]);
    } finally { release(); }
  });
}

test('keeps focus where the user moved it while reviewing the local scope', async ({ page }) => {
  const plan = { version: 1, operations: ['spending'] };
  const accountScope = { mode: 'all', label: 'Todas las cuentas', accountNames: ['Cuenta sintética A'], accountIds: ['a'] };
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    await route.fulfill({ json: body.confirmed ? { plan } : { preview: { model, input: 'Public example' }, confirmationId } });
  });
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    await wait;
    await route.fulfill({ json: { localPreview: { accountScope, currency: 'EUR', revision: 'a'.repeat(64) } } });
  });
  await openHybrid(page);
  await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
  await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
  const review = page.getByRole('button', { name: 'Revisar cuentas y fechas' });
  await review.press('Enter');
  try {
    await expect(page.getByRole('button', { name: 'Cancelar operación' })).toBeVisible();
    const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
    await question.focus();
    release();
    await expect(page.getByRole('button', { name: 'Confirmar y calcular en local' })).toBeVisible();
    await expect(question).toBeFocused();
  } finally { release(); }
});

test('explains why a monthly reference needs a closed month before local calculation', async ({ page }) => {
  const plan = { version: 1, operations: ['spending', 'cash-flow'] };
  const calls: Record<string, unknown>[] = [];
  const accountScope = { mode: 'all', label: 'Todas las cuentas', accountNames: ['Cuenta sintética A'], accountIds: ['a'] };
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    await route.fulfill({ json: body.confirmed ? { plan } : { preview: { model, input: 'Public example' }, confirmationId } });
  });
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    calls.push(route.request().postDataJSON());
    await route.fulfill({ json: { localPreview: { accountScope, currency: 'EUR', revision: 'a'.repeat(64) } } });
  });
  await openHybrid(page);
  await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
  await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
  const month = page.getByLabel('Mes de cálculo local');
  await expect(page.getByText('Referencia mensual (no es una previsión)', { exact: true })).toBeVisible();
  await expect(month).toHaveAccessibleDescription(/mes natural completo y cerrado.*demás operaciones/u);
  await expect(month).toHaveAttribute('aria-invalid', 'false');
  await month.fill('2026-11');
  await expect(month).toHaveAccessibleDescription('');
  await month.fill('2026-12');
  await expect(month).toHaveAccessibleDescription(/mes natural completo y cerrado/u);
  expect(calls).toHaveLength(0);
  await page.getByRole('button', { name: 'Revisar cuentas y fechas' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Confirmar y calcular en local' })).toBeEnabled();
  expect(calls).toMatchObject([{ confirmed: false, startDate: '2026-12-01', endDate: '2026-12-14' }]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

for (const { name, goal, endDay, hasTrend, rollover } of [
  { name: 'spending', goal: 'spending', endDay: '31', hasTrend: false },
  { name: 'trend', goal: 'trend', endDay: '28', hasTrend: true },
  { name: 'spending across midnight', goal: 'spending', endDay: '30', hasTrend: false, rollover: true },
]) {
  test(`reviews and calculates the current month with matching dates for ${name}`, async ({ page }) => {
    const endDate = '2026-03-' + endDay;
    const plan = { version: 1, operations: [goal] };
    const calls: Record<string, unknown>[] = [];
    const accountScope = { mode: 'all', label: 'Todas las cuentas', accountNames: ['Cuenta sintética A'], accountIds: ['a'] };
    await page.route('**/api/v1/assistant/plan', async route => {
      const body = route.request().postDataJSON();
      await route.fulfill({ json: body.confirmed ? { plan } : { preview: { model, input: 'Public example' }, confirmationId } });
    });
    await page.route('**/api/v1/assistant/apply-plan', async route => {
      const body = route.request().postDataJSON();
      calls.push(body);
      if (rollover && !body.confirmed) await page.clock.setFixedTime(new Date('2026-03-31T12:00:00Z'));
      await route.fulfill({ json: body.confirmed ? {} : { localPreview: { accountScope, currency: 'EUR', revision: 'a'.repeat(64) } } });
    });
    await openHybrid(page, rollover ? '2026-03-30T12:00:00Z' : '2026-03-31T12:00:00Z');
    await page.getByLabel('Operación de interés').selectOption(goal);
    await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
    await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
    await page.getByRole('button', { name: 'Revisar cuentas y fechas' }).press('Enter');
    const scope = page.getByLabel('Alcance del cálculo local');
    await expect(scope).toContainText(endDay + ' mar');
    await expect(scope.getByText('Periodo anterior', { exact: true })).toHaveCount(hasTrend ? 1 : 0);
    expect(calls).toHaveLength(1);
    await page.getByRole('button', { name: 'Confirmar y calcular en local' }).press('Enter');
    await expect.poll(() => calls).toMatchObject([
      { confirmed: false, startDate: '2026-03-01', endDate, previousEndDate: '2026-02-28' },
      { confirmed: true, startDate: '2026-03-01', endDate, previousEndDate: '2026-02-28', revision: 'a'.repeat(64) },
    ]);
  });
}


test('cannot confirm an empty scope and can review again without resending the public plan', async ({ page }) => {
  const plan = { version: 1, operations: ['spending'] };
  const publicCalls: boolean[] = [];
  const localCalls: Record<string, unknown>[] = [];
  const emptyScope = { mode: 'all', label: 'Todas las cuentas abiertas', accountNames: [], accountIds: [] };
  const validScope = { mode: 'selected', label: 'Una cuenta', accountNames: ['Cuenta sintética B'], accountIds: ['b'] };
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    publicCalls.push(body.confirmed);
    await route.fulfill({ json: body.confirmed ? { plan } : { preview: { model, input: 'Public example' }, confirmationId } });
  });
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    const body = route.request().postDataJSON();
    localCalls.push(body);
    const review = { accountScope: localCalls.length === 1 ? emptyScope : validScope, currency: 'EUR', revision: 'b'.repeat(64) };
    await route.fulfill({ json: body.confirmed ? {} : { localPreview: review } });
  });
  await openHybrid(page);
  await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
  await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
  await page.getByRole('button', { name: 'Revisar cuentas y fechas', exact: true }).press('Enter');
  const confirm = page.getByRole('button', { name: 'Confirmar y calcular en local' });
  await expect(page.getByRole('status').filter({ hasText: 'No hay cuentas incluidas para calcular.' })).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Evidencia financiera' })).toHaveCount(0);
  const settings = page.getByRole('link', { name: 'Revisar cuentas en Configuración (otra pestaña)' });
  const [tab] = await Promise.all([page.waitForEvent('popup'), settings.press('Enter')]);
  await expect(tab).toHaveURL(/\/settings#account-scope-heading$/u);
  await expect(tab.getByRole('heading', { name: 'Cuentas incluidas', exact: true })).toBeVisible();
  await tab.close();
  expect(localCalls).toHaveLength(1);
  await page.getByRole('button', { name: 'Volver a revisar cuentas y fechas' }).press('Enter');
  await expect(page.getByLabel('Alcance del cálculo local')).toContainText('Cuenta sintética B');
  await expect(confirm).toBeFocused();
  expect(localCalls.map(call => ({ confirmed: call.confirmed, revision: call.revision })))
    .toEqual([{ confirmed: false, revision: undefined }, { confirmed: false, revision: undefined }]);
  await confirm.press('Enter');
  await expect.poll(() => localCalls[2]).toMatchObject({ confirmed: true, revision: 'b'.repeat(64) });
  expect(publicCalls).toEqual([false, true]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});


test('warns about a known empty scope before asking for a potentially billable plan', async ({ page, request }) => {
  const saved = await request.put('http://127.0.0.1:3000/api/v1/preferences/accounts', { data: { mode: 'selected', accountIds: [] } });
  expect(saved.ok()).toBe(true);
  const publicCalls: unknown[] = [];
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    publicCalls.push(body);
    await route.fulfill({ json: body.confirmed ? { plan: { version: 1, operations: ['spending'] } }
      : { preview: { model, input: 'Public example' }, confirmationId } });
  });
  await openHybrid(page);
  const review = page.getByRole('button', { name: 'Ver contenido antes de enviar' });
  await expect(review).toHaveAccessibleDescription(/No hay cuentas incluidas para calcular en local/u);
  await page.getByRole('link', { name: 'Revisar cuentas antes de pedir el plan' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas', exact: true })).toBeFocused();
  expect(publicCalls).toEqual([]);
  await review.press('Enter');
  const send = page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' });
  await expect(send).toBeFocused();
  await expect(send).toHaveAccessibleDescription(/No hay cuentas incluidas.*puede generar un coste/u);
  expect(publicCalls).toEqual([{ provider: 'openai', model, goal: 'spending', confirmed: false }]);
  await send.press('Enter');
  await expect(page.getByText('Operaciones propuestas por OpenAI')).toBeVisible();
  expect(publicCalls).toEqual([{ provider: 'openai', model, goal: 'spending', confirmed: false },
    { provider: 'openai', model, goal: 'spending', confirmed: true, confirmationId }]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('offers a local template after a rejected remote plan without resending or calculating automatically', async ({ page }) => {
  const publicCalls: unknown[] = [];
  const localCalls: Record<string, unknown>[] = [];
  const accountScope = { mode: 'all', label: 'Cuentas incluidas', accountNames: ['Cuenta sintética'], accountIds: ['a'] };
  const revision = 'a'.repeat(64);
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    publicCalls.push(body);
    await route.fulfill(body.confirmed ? { status: 422, json: {} }
      : { json: { preview: { model, input: 'Public example' }, confirmationId } });
  });
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    const body = route.request().postDataJSON();
    localCalls.push(body);
    await route.fulfill({ json: body.confirmed ? {} : { localPreview: { accountScope, currency: 'EUR', revision } } });
  });
  await openHybrid(page);
  await page.getByLabel('Operación de interés').selectOption('trend');
  const review = page.getByRole('button', { name: 'Ver contenido antes de enviar' });
  await review.press('Enter');
  await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
  await expect(page.locator('.assistant-hybrid').getByRole('alert')).toContainText('OpenAI no devolvió un plan que se pueda aplicar.');
  const template = page.getByRole('button', { name: 'Usar una plantilla local' });
  await expect(review).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(template).toBeFocused();
  expect(localCalls).toEqual([]);
  expect(publicCalls).toHaveLength(2);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Plantilla de Personal Budget', { exact: true })).toBeVisible();
  await expect(page.getByText('Operaciones propuestas por OpenAI', { exact: true })).toHaveCount(0);
  expect(localCalls).toEqual([]);
  const reviewLocal = page.getByRole('button', { name: 'Revisar cuentas y fechas' });
  await expect(reviewLocal).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Alcance del cálculo local')).toContainText('Cuenta sintética');
  const submitLocal = page.getByRole('button', { name: 'Confirmar y calcular en local' });
  await expect(submitLocal).toBeFocused();
  expect(localCalls).toHaveLength(1);
  expect(localCalls[0]).toMatchObject({ plan: { version: 1, operations: ['trend'] }, confirmed: false });
  await page.keyboard.press('Enter');
  await expect.poll(() => localCalls[1]).toMatchObject({ plan: { version: 1, operations: ['trend'] }, confirmed: true, revision });
  expect(publicCalls).toHaveLength(2);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('keeps the approved recipe and local review during a separate public chat', async ({ page }) => {
  const calls = { plans: 0, calculations: 0, chat: 0 };
  const { promise: waitForRelease, resolve: release } = Promise.withResolvers<void>();
  const { promise: started, resolve: reportStart } = Promise.withResolvers<void>();
  await page.route('**/api/v1/assistant/plan', async route => {
    calls.plans += 1;
    const body = route.request().postDataJSON();
    expect(Object.keys(body).sort()).toEqual((body.confirmed ?
      ['confirmationId', 'confirmed', 'goal', 'model', 'provider'] : ['confirmed', 'goal', 'model', 'provider']).sort());
    await route.fulfill({ json: body.confirmed
      ? { plan: { version: 1, operations: ['spending'] } }
      : { preview: { model, input: 'Compare spending.' }, confirmationId } });
  });
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    calls.calculations += 1;
    expect(route.request().postDataJSON()).toMatchObject({ confirmed: false, startDate: '2026-10-01' });
    await route.fulfill({ json: { localPreview: {
      accountScope: { mode: 'selected', label: 'Cuenta local sintética', accountNames: ['Cuenta local sintética'], accountIds: ['a'] },
      currency: 'EUR', revision: 'a'.repeat(64),
    } } });
  });
  await page.route('**/api/v1/assistant/chat', async route => {
    calls.chat += 1;
    expect(route.request().postDataJSON()).toEqual({
      provider: 'openai', model, question: '¿Qué es un presupuesto?', publicDataConfirmed: true,
    });
    reportStart();
    await waitForRelease;
    await route.fulfill({ json: { data: { provider: 'openai', model, answer: 'Respuesta pública sintética.' } } });
  });
  await openHybrid(page);
  await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
  await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
  await expect(page.getByText('Operaciones propuestas por OpenAI')).toBeVisible();
  const localMonth = page.getByLabel('Mes de cálculo local');
  await localMonth.fill('2026-10');
  await page.getByRole('button', { name: 'Revisar cuentas y fechas' }).press('Enter');
  const confirmLocal = page.getByRole('button', { name: 'Confirmar y calcular en local' });
  await expect(confirmLocal).toBeEnabled();

  try {
    await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('¿Qué es un presupuesto?');
    await page.getByRole('region', { name: 'Antes de enviar a OpenAI' }).getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Enviar consulta a OpenAI' }).press('Enter');
    await started;
    await expect(localMonth).toHaveValue('2026-10');
    await expect(confirmLocal).toBeDisabled();
    await expect(page.getByText('Cuenta local sintética', { exact: true })).toBeVisible();
  } finally { release(); }

  await expect(page.getByText('Respuesta pública sintética.', { exact: true })).toBeVisible();
  await expect(confirmLocal).toBeEnabled();
  await expect(localMonth).toHaveValue('2026-10');
  expect(calls).toEqual({ plans: 2, calculations: 1, chat: 1 });
});

test('requires a new local review after changing budget without requesting another public plan', async ({ page }) => {
  const publicCalls: boolean[] = [];
  const localCalls: Record<string, unknown>[] = [];
  const plan = { version: 1, operations: ['spending'] };
  const accountScope = { mode: 'selected', label: 'Una cuenta', accountNames: ['Cuenta sintética'], accountIds: ['a'] };
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    publicCalls.push(body.confirmed);
    await route.fulfill({ json: body.confirmed ? { plan } : { preview: { model, input: 'Public example' }, confirmationId } });
  });
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    const body = route.request().postDataJSON();
    localCalls.push(body);
    if (!body.confirmed) {
      await route.fulfill({ json: { localPreview: { accountScope, currency: 'EUR', revision: (localCalls.length === 1 ? 'a' : 'b').repeat(64) } } });
    } else if (body.revision === 'a'.repeat(64)) {
      await route.fulfill({ status: 409, json: { error: { code: 'ANALYSIS_SCOPE_CHANGED' } } });
    } else {
      await route.fulfill({ json: { data: { accountScope, evidence: {
        currency: 'EUR', period: { startDate: body.startDate, endDate: body.endDate, temporalStatus: 'ended' },
        coverage: { nonTransferCount: 1, excludedTransferCount: 0, unconvertedCount: 0 },
        metrics: [{ operation: 'spending', expenseMinor: 12500 }],
      } } } });
    }
  });
  await openHybrid(page);
  await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
  await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
  const review = page.getByRole('button', { name: 'Revisar cuentas y fechas', exact: true });
  await review.press('Enter');
  const confirm = page.getByRole('button', { name: 'Confirmar y calcular en local' });
  await expect(confirm).toBeFocused();
  await confirm.press('Enter');
  await expect(page.getByText('La revisión ya no es válida para el presupuesto actual. Vuelve a revisar las cuentas, las fechas y la divisa antes de calcular.')).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await expect(review).toBeFocused();
  await expect(page.getByRole('region', { name: 'Evidencia financiera' })).toHaveCount(0);
  expect(localCalls).toHaveLength(2);
  await review.press('Enter');
  await expect(confirm).toBeFocused();
  await expect(page.getByLabel('Alcance del cálculo local')).toContainText('Cuenta sintética');
  await confirm.press('Enter');
  await expect(page.getByRole('region', { name: 'Evidencia financiera' })).toContainText(/125,00\s*€/u);
  expect(localCalls.map(call => ({ confirmed: call.confirmed, revision: call.revision }))).toEqual([
    { confirmed: false, revision: undefined }, { confirmed: true, revision: 'a'.repeat(64) },
    { confirmed: false, revision: undefined }, { confirmed: true, revision: 'b'.repeat(64) },
  ]);
  expect(publicCalls).toEqual([false, true]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('compatible planner previews the configured destination without copying the draft', async ({ page }) => {
  const provider = 'custom-demo';
  const destination = 'https://demo.example/v1/chat/completions';
  const requests: Record<string, unknown>[] = [];
  await page.setViewportSize({ width: 320, height: 900 });
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { providers: [{
    id: provider, label: 'Demo', status: 'configured', configured: true,
    models: [{ id: model, status: 'configured', capabilities: { textGeneration: true }, capabilitySupport: {} }],
  }] } }));
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    await route.fulfill({ json: body.confirmed ? { plan: { version: 1, operations: ['spending'] } }
      : { preview: { model, messages: [] }, destination, confirmationId } });
  });
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption(provider);
  await page.getByLabel('Modelo').selectOption(model);
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('Texto privado');
  await page.getByText('Preparar un plan público con Demo o usar una plantilla local').click();
  await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
  await expect(page.getByText('Contenido para ' + destination)).toBeVisible();
  expect(requests).toEqual([{ provider, model, goal: 'spending', confirmed: false }]);
  await page.getByRole('button', { name: 'Confirmar y enviar a Demo' }).press('Enter');
  await expect(page.getByText('Operaciones propuestas por Demo')).toBeVisible();
  expect(requests[1]).toEqual({ provider, model, goal: 'spending', confirmed: true, confirmationId });
});
