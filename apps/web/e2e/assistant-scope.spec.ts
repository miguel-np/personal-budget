import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
const capabilitySupport = { streaming: 'unsupported', structuredOutput: 'unsupported', toolCalling: 'unsupported' };
const fixture = 'http://127.0.0.1:3000';
const query = '¿Qué gastos registré?';
const notice = 'Cambió el ámbito del análisis. Vuelve a consultar en local para ver las cifras vigentes.';

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

function localResult(answer: string, label: string) {
  return { data: {
    provider: 'ollama', model: 'local-synthetic', answer, accountScope: { label },
    summary: { currency: 'EUR', startDate: '2026-09-01', endDate: '2026-09-30',
      incomeMinor: 75000, expenseMinor: 50000, savingsMinor: 25000, savingsRatePercent: 33.3,
      transactionCount: 6, excludedTransferCount: 2, unconvertedTransactionCount: 0, warnings: [], expensesByCategory: [] },
  } };
}

async function startChat(page: Page, provider: 'ollama' | 'openai') {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: { providers: [
    { id: 'ollama', label: 'Ollama local', status: 'available', configured: true, capabilities,
      models: [{ id: 'local-synthetic', status: 'available', capabilities, capabilitySupport }] },
    { id: 'openai', label: 'OpenAI API', status: 'configured', configured: true, capabilities,
      models: [{ id: 'public-synthetic', status: 'configured', capabilities, capabilitySupport }] },
  ] } }));
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption(provider);
  await page.getByLabel('Modelo').selectOption(provider === 'ollama' ? 'local-synthetic' : 'public-synthetic');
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

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

test('saving another scope removes the displayed local result and keeps the month and draft', async ({ page }) => {
  await page.route('**/api/v1/assistant/chat', (route) => route.fulfill({ json: localResult('Respuesta anterior.', 'Ámbito anterior') }));
  await startChat(page, 'ollama');
  const month = page.getByLabel('Mes a analizar');
  await month.fill('2026-09');
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  await question.fill(query);
  await page.getByRole('button', { name: 'Consultar en local' }).press('Enter');
  await expect(page.getByText('Respuesta anterior.', { exact: true })).toBeVisible();
  await saveScope(page);
  await expect(page.getByText('Respuesta anterior.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Importes calculados por la aplicación' })).toHaveCount(0);
  await expect(page.getByText(notice)).toBeVisible();
  await expect(question).toHaveValue(query);
  await expect(month).toHaveValue('2026-09');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('saving another scope cancels a late local response and allows a new manual query', async ({ page }) => {
  const responseGate = deferred();
  const began = deferred();
  const released = deferred();
  let requests = 0;
  await page.route('**/api/v1/assistant/chat', async (route) => {
    requests += 1;
    if (requests > 1) return route.fulfill({ json: localResult('Respuesta del ámbito nuevo.', 'Cuenta sintética secundaria') });
    began.resolve();
    await responseGate.promise;
    await route.fulfill({ json: localResult('Respuesta tardía del ámbito anterior.', 'Ámbito anterior') }).catch(() => undefined);
    released.resolve();
  });
  await startChat(page, 'ollama');
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  await question.fill(query);
  const send = page.getByRole('button', { name: 'Consultar en local' });
  await send.press('Enter');
  await began.promise;
  const cancelled = page.waitForEvent('requestfailed', { predicate: (request) => request.url().endsWith('/api/v1/assistant/chat') });
  await saveScope(page);
  await expect(send).toBeEnabled();
  await cancelled;
  await question.focus();
  responseGate.resolve();
  await released.promise;
  await expect(question).toBeFocused();
  await expect(page.getByText('Respuesta tardía del ámbito anterior.', { exact: true })).toHaveCount(0);
  expect(requests).toBe(1);
  await send.press('Enter');
  await expect(page.getByText('Respuesta del ámbito nuevo.', { exact: true })).toBeVisible();
  await expect(page.getByText(notice)).toHaveCount(0);
  expect(requests).toBe(2);
});

test('scope changes do not reset public consent or interrupt public chat', async ({ page }) => {
  const responseGate = deferred();
  const began = deferred();
  let requests = 0;
  await page.route('**/api/v1/assistant/chat', async (route) => {
    requests += 1;
    expect(route.request().postDataJSON()).toEqual({
      provider: 'openai', model: 'public-synthetic', publicDataConfirmed: true, question: '¿Qué es un presupuesto?',
    });
    began.resolve();
    await responseGate.promise;
    return route.fulfill({ json: { data: { provider: 'openai', model: 'public-synthetic', answer: 'Respuesta pública sintética.' } } });
  });
  await startChat(page, 'openai');
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('¿Qué es un presupuesto?');
  const consent = page.getByRole('region', { name: 'Antes de enviar a OpenAI' }).getByRole('checkbox');
  await consent.check();
  await saveScope(page);
  await expect(consent).toBeChecked();
  await page.getByRole('button', { name: 'Enviar consulta a OpenAI' }).press('Enter');
  await began.promise;
  await saveScope(page, false);
  responseGate.resolve();
  await expect(page.getByText('Respuesta pública sintética.', { exact: true })).toBeVisible();
  await expect(page.getByText(notice)).toHaveCount(0);
  expect(requests).toBe(1);
  await saveScope(page);
  await expect(page.getByText('Respuesta pública sintética.', { exact: true })).toBeVisible();
});

test('cancelling a remote consultation explains delivery uncertainty and requires fresh consent', async ({ page }) => {
  const responseGate = deferred();
  const began = deferred();
  let requests = 0;
  await page.route('**/api/v1/assistant/chat', async (route) => {
    requests += 1;
    began.resolve();
    await responseGate.promise;
    await route.fulfill({ json: { data: { provider: 'openai', model: 'public-synthetic', answer: 'Respuesta pública tardía.' } } })
      .catch(() => undefined);
  });
  await startChat(page, 'openai');
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  const consent = page.getByRole('region', { name: 'Antes de enviar a OpenAI' }).getByRole('checkbox');
  const send = page.getByRole('button', { name: 'Enviar consulta a OpenAI' });
  await question.fill('¿Qué es un presupuesto?');
  await consent.check();
  await send.press('Enter');
  await began.promise;
  try {
    const cancelled = page.waitForEvent('requestfailed', {
      predicate: (request) => request.url().endsWith('/api/v1/assistant/chat'),
    });
    await page.getByRole('button', { name: 'Cancelar consulta' }).press('Enter');
    expect((await cancelled).failure()?.errorText).toContain('ERR_ABORTED');
    await expect(page.locator('.assistant-composer').getByRole('status').filter({ hasText: 'Has dejado de esperar.' })).toContainText(
      'Has dejado de esperar. El proveedor podría haber recibido y cobrado la consulta. No se reenviará automáticamente. El borrador se conserva.',
    );
    await expect(question).toHaveValue('¿Qué es un presupuesto?');
    await expect(question).toBeFocused();
    await expect(consent).not.toBeChecked();
    await expect(send).toBeDisabled();
  } finally { responseGate.resolve(); }
  await expect(page.getByText('Respuesta pública tardía.', { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(requests).toBe(1);
});

test('leaving the assistant disconnects pending public chat without resending after return', async ({ page }) => {
  const responseGate = deferred();
  const began = deferred();
  let requests = 0;
  await page.route('**/api/v1/assistant/chat', async (route) => {
    requests += 1;
    began.resolve();
    await responseGate.promise;
    await route.fulfill({ json: { data: { provider: 'openai', model: 'public-synthetic', answer: 'Respuesta pública tardía.' } } })
      .catch(() => undefined);
  });
  await startChat(page, 'openai');
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('¿Qué es un presupuesto?');
  const consent = page.getByRole('region', { name: 'Antes de enviar a OpenAI' }).getByRole('checkbox');
  await consent.press('Space');
  await expect(consent).toBeChecked();
  const send = page.getByRole('button', { name: 'Enviar consulta a OpenAI' });
  await send.press('Enter');
  await began.promise;
  try {
    const cancelled = page.waitForEvent('requestfailed', {
      predicate: (request) => request.url().endsWith('/api/v1/assistant/chat'),
    });
    await page.getByRole('link', { name: 'Resumen', exact: true }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Asistente financiero', exact: true })).toHaveCount(0);
    expect((await cancelled).failure()?.errorText).toContain('ERR_ABORTED');
  } finally {
    responseGate.resolve();
  }
  await page.getByRole('link', { name: 'Asistente', exact: true }).press('Enter');
  const provider = page.getByLabel('Proveedor de IA');
  await expect(provider).toHaveValue('');
  await provider.selectOption('openai');
  await page.getByLabel('Modelo').selectOption('public-synthetic');
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('¿Qué es un presupuesto?');
  await expect(consent).not.toBeChecked();
  await expect(send).toBeDisabled();
  await expect(page.getByText('Respuesta pública tardía.', { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(requests).toBe(1);
});

test('keyboard opts into local analysis and reads deterministic evidence', async ({ page }) => {
  let requests = 0;
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  const spendingEvidence = '7d9cec91-e554-4de6-bf09-d1e5ab236eab';
  const calculatedAt = '2026-12-14T12:00:00.000Z';
  const unavailableEvidence = '1a8dd8a7-b559-45f2-a4a0-308b206c90f8';
  await startChat(page, 'ollama');
  await page.route('**/api/v1/assistant/chat', async route => {
    requests += 1;
    expect(route.request().postDataJSON()).toMatchObject({ provider: 'ollama', analysis: true });
    await route.fulfill({ json: { data: {
      provider: 'ollama', model: 'local-synthetic', answer: 'Gasto observado.',
      answerEvidenceIds: [spendingEvidence, unavailableEvidence],
      accountScope: { mode: 'all', effectiveMode: 'selected', label: 'Cuentas seleccionadas: Cuenta sintética secundaria', accountIds: ['private-account-id'], accountNames: ['Cuenta sintética secundaria'] },
      evidence: {
        calculatedAt, currency: 'EUR', period: { startDate: '2026-12-01', endDate: '2026-12-14', temporalStatus: 'open' },
        coverage: { nonTransferCount: 2, excludedTransferCount: 1, unconvertedCount: 0 },
        previousPeriod: { startDate: '2026-11-01', endDate: '2026-11-14', temporalStatus: 'ended' },
        previousCoverage: { nonTransferCount: 1, excludedTransferCount: 3, unconvertedCount: 0 },
        metrics: [{ operation: 'spending', expenseMinor: 12500, evidenceId: spendingEvidence },
          { operation: 'trend', unavailable: ['previous-unclassified-inflow'], evidenceId: unavailableEvidence }],
      },
    } } });
  });
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill(query);
  await page.getByRole('checkbox', { name: /Análisis libre/ }).press('Space');
  await page.getByRole('button', { name: 'Consultar en local' }).press('Enter');
  const evidence = page.getByRole('region', { name: 'Evidencia financiera' });
  await expect(evidence).toContainText('125');
  await expect(evidence).toContainText('Cuentas seleccionadas: Cuenta sintética secundaria');
  await expect(evidence).toContainText('3 traspasos excluidos');
  await expect(evidence.locator('time')).toHaveAttribute('datetime', calculatedAt);
  await expect(evidence).toContainText('No indica cuándo se actualizaron los movimientos.');
  await expect(evidence).toContainText('Hay entradas pendientes de clasificación en el periodo anterior.');
  await expect(evidence).not.toContainText('pendientes de conversión');
  await expect(page.getByRole('heading', { name: 'Explicación local' })).toBeFocused();
  const link = page.getByRole('button', { name: 'Ver evidencia: Gasto neto' });
  await expect(page.getByRole('button', { name: 'Ver evidencia: Comparación de gasto' })).toHaveCount(0);
  await link.press('Enter');
  await expect(evidence.getByRole('heading', { name: 'Gasto neto', exact: true })).toBeFocused();
  expect(new URL(page.url()).hash).toBe('');
  await page.clock.setFixedTime(new Date('2026-12-18T09:30:00Z'));
  await page.getByText('Descargar o imprimir cifras citadas', { exact: true }).click();
  await expect(page.getByText(/Contiene cifras privadas/)).toBeVisible();
  await expect(page.getByText('Ámbito de cuentas: Cuentas seleccionadas', { exact: true })).toBeVisible();
  expect(downloads).toBe(0);
  const started = page.waitForEvent('download');
  const downloadButton = page.getByRole('button', { name: 'Descargar CSV de evidencia' });
  await downloadButton.press('Enter');
  const download = await started;
  expect(download.suggestedFilename()).toBe('personal-budget-evidencia-2026-12-01_a_2026-12-14.csv');
  const csv = await readFile(await download.path(), 'utf8');
  expect(csv).toContain('"125,00";"EUR";"registrado"');
  expect(csv).toContain(spendingEvidence);
  expect(csv).toContain(calculatedAt);
  expect(csv).not.toContain('2026-12-18');
  expect(csv).not.toContain(unavailableEvidence);
  expect(csv).not.toContain('Cuenta sintética secundaria');
  expect(csv).not.toContain('private-account-id');
  expect(csv).toContain('"ámbito de cuentas"');
  expect(csv).toContain('"Cuentas seleccionadas"');
  expect(csv).not.toContain('"Todas las cuentas abiertas"');
  expect(csv).not.toContain(query);
  expect(requests).toBe(1);
  await expect(downloadButton).toBeFocused();
  const printButton = page.getByRole('button', { name: 'Imprimir / Guardar como PDF' });
  const [printView] = await Promise.all([page.waitForEvent('popup'), printButton.press('Enter')]);
  await expect(printView.getByRole('heading', { name: 'Cifras citadas por el Asistente' })).toBeVisible();
  await expect(printView.locator('body')).toHaveCSS('font-family', /Arial/u);
  await expect(printView.locator('table')).toHaveCSS('border-collapse', 'collapse');
  await expect(printView.getByRole('cell', { name: '125,00 EUR' })).toBeVisible();
  await expect(printView.locator('time')).toHaveAttribute('datetime', calculatedAt);
  await expect(printView.getByText('Cuenta sintética secundaria', { exact: false })).toHaveCount(0);
  await expect(printView.getByText('Ámbito de cuentas: Cuentas seleccionadas', { exact: true })).toBeVisible();
  await expect(printView.getByText('private-account-id', { exact: false })).toHaveCount(0);
  await expect(printView.getByText(query, { exact: true })).toHaveCount(0);
  expect(printView.url()).toBe('http://127.0.0.1:4173/personal-budget-print.html');
  expect(requests).toBe(1);
  await printView.close();
  await expect(printButton).toBeFocused();
  const movements = evidence.getByRole('link', { name: 'Revisar movimientos del periodo', exact: true });
  await expect(movements).toHaveAttribute('href', '/movements?startDate=2026-12-01&endDate=2026-12-14');
  await expect(movements).toHaveAccessibleDescription(/otra pestaña.*traspasos/u);
  await expect(evidence.getByRole('link', { name: 'Revisar movimientos del periodo anterior', exact: true }))
    .toHaveAttribute('href', '/movements?startDate=2026-11-01&endDate=2026-11-14');
  const [detail] = await Promise.all([page.waitForEvent('popup'), movements.press('Enter')]);
  await expect(detail.getByRole('heading', { name: 'Movimientos', exact: true })).toBeVisible();
  expect(new URL(detail.url()).pathname).toBe('/movements');
  expect(new URL(page.url()).pathname).toBe('/assistant');
  await expect(evidence.getByRole('heading', { name: 'Gasto neto', exact: true })).toBeVisible();
  expect(requests).toBe(1);
  await detail.close();



  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('cancelling local analysis returns keyboard focus and clears the one-time choice', async ({ page }) => {
  const began = deferred();
  const responseGate = deferred();
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/v1/assistant/chat', async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      began.resolve();
      await responseGate.promise;
    }
    await route.fulfill({ json: localResult('Respuesta local.', 'Ámbito actual') }).catch(() => undefined);
  });
  await startChat(page, 'ollama');
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  const optIn = page.getByRole('checkbox', { name: 'Análisis libre local' });
  await question.fill(query);
  await optIn.press('Space');
  const submit = page.getByRole('button', { name: 'Consultar en local' });
  await submit.press('Enter');
  await began.promise;
  try {
    const aborted = page.waitForEvent('requestfailed', {
      predicate: (request) => request.url().endsWith('/api/v1/assistant/chat'),
    });
    await page.getByRole('button', { name: 'Cancelar consulta' }).press('Enter');
    expect((await aborted).failure()?.errorText).toContain('ERR_ABORTED');
    await expect(question).toBeFocused();
    await expect(question).toHaveValue(query);
    await expect(optIn).not.toBeChecked();
    await expect(page.locator('.assistant-composer').getByRole('status').filter({ hasText: 'Consulta cancelada.' })).toContainText('El borrador se conserva.');
    expect(requests).toHaveLength(1);
  } finally {
    responseGate.resolve();
  }
  await expect(page.getByRole('heading', { name: 'Explicación local' })).toHaveCount(0);
  await submit.press('Enter');
  await expect(page.getByRole('heading', { name: 'Explicación local' })).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({ provider: 'ollama', analysis: true });
  expect(requests[1]).toMatchObject({ provider: 'ollama' });
  expect(requests[1]).not.toHaveProperty('analysis');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a missing monthly reference is not shown as zero or as a balance forecast', async ({ page }) => {
  await page.route('**/api/v1/assistant/chat', route => route.fulfill({ json: { data: {
    provider: 'ollama', model: 'local-synthetic',
    answer: 'No hay evidencia suficiente para responder a esta pregunta.',
    accountScope: { label: 'Cuenta sintética A' },
    evidence: {
      currency: 'EUR', period: { startDate: '2026-12-01', endDate: '2026-12-14', temporalStatus: 'open' },
      coverage: { nonTransferCount: 2, excludedTransferCount: 0, unconvertedCount: 0 },
      metrics: [{ operation: 'cash-flow', unavailable: ['cash-flow-period'] }],
    },
  } } }));
  await startChat(page, 'ollama');
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('¿Cuál es mi referencia mensual?');
  await page.getByRole('checkbox', { name: 'Análisis libre local' }).check();
  await page.getByRole('button', { name: 'Consultar en local' }).press('Enter');
  const evidence = page.getByRole('region', { name: 'Evidencia financiera' });
  await expect(evidence).toContainText('La referencia mensual necesita meses naturales completos y cerrados.');
  await expect(evidence).not.toContainText('€');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('shows saved accounts and both dates before a local request without sending automatically', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/v1/assistant/chat', async route => {
    requests += 1;
    await route.abort();
  });
  await startChat(page, 'ollama');
  const scope = page.getByRole('group', { name: 'Datos que se consultan en local' });
  await expect(scope).toContainText('Todas las cuentas abiertas');
  await expect(scope).toContainText('1 dic 2026 a 14 dic 2026');
  await expect(scope).toContainText('1 nov 2026 a 14 nov 2026');
  await page.getByRole('link', { name: 'Revisar cuentas', exact: true }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas', exact: true })).toBeFocused();
  await saveScope(page);
  await expect(scope).toContainText('Cuenta sintética secundaria');
  await page.getByLabel('Mes a analizar').fill('2026-10');
  await expect(scope).toContainText('1 oct 2026 a 31 oct 2026');
  await expect(scope).toContainText('1 sept 2026 a 30 sept 2026');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await expect(scope).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  expect(requests).toBe(0);
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await expect(scope).toHaveCount(0);
  expect(requests).toBe(0);
});

test('category evidence compares positive amounts without hiding zero or negative values', async ({ page }) => {
  await startChat(page, 'ollama');
  await page.route('**/api/v1/assistant/chat', route => route.fulfill({ json: { data: {
    provider: 'ollama', model: 'local-synthetic', answer: 'Gastos agrupados.',
    accountScope: { label: 'Cuenta sintética A' },
    evidence: {
      currency: 'EUR', period: { startDate: '2026-12-01', endDate: '2026-12-14', temporalStatus: 'open' },
      coverage: { nonTransferCount: 6, excludedTransferCount: 0, unconvertedCount: 0 },
      metrics: [{ operation: 'categories', omitted: 1, categories: [
        { label: 'Alimentación', amountMinor: 20000, movementCategoryId: 'synthetic-food' }, { label: 'Transporte', amountMinor: 5000 },
        { label: 'Ocio', amountMinor: 0 }, { label: 'Ajustes', amountMinor: -2500 },
      ] }],
    },
  } } }));
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('Ver el gasto por categoría');
  await page.getByRole('checkbox', { name: 'Análisis libre local' }).check();
  await page.getByRole('button', { name: 'Consultar en local' }).press('Enter');
  const list = page.getByRole('list', { name: 'Importes por categoría' });
  await expect(list.getByRole('listitem')).toHaveCount(4);
  await expect(list.getByRole('listitem').filter({ hasText: 'Ocio' }).getByText('0,00 €', { exact: true })).toBeVisible();
  await expect(list.getByRole('listitem').filter({ hasText: 'Ajustes' }).getByText('-25,00 €', { exact: true })).toBeVisible();
  const bars = list.locator('.analysis-category-bar');
  await expect(bars).toHaveCount(2);
  await expect(bars.nth(0)).toHaveAttribute('style', 'width: 100%;');
  await expect(bars.nth(1)).toHaveAttribute('style', 'width: 25%;');
  await expect(page.getByText('Queda 1 categoría sin mostrar.')).toBeVisible();
  const categoryLink = list.getByRole('link', { name: 'Revisar movimientos: Alimentación', exact: true });
  await expect(categoryLink).toHaveAttribute('href', '/movements?startDate=2026-12-01&endDate=2026-12-14&categoryId=synthetic-food');
  await expect(list.getByRole('link', { name: 'Revisar movimientos: Transporte', exact: true })).toHaveCount(0);
  const [detail] = await Promise.all([page.waitForEvent('popup'), categoryLink.press('Enter')]);
  await expect(detail.getByRole('heading', { name: 'Movimientos', exact: true })).toBeVisible();
  expect(new URL(detail.url()).searchParams.get('categoryId')).toBe('synthetic-food');
  await expect(list).toBeVisible();
  await detail.close();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

test('shows an observed zero for one period without presenting a comparison or export', async ({ page }) => {
  const id = '1a8dd8a7-b559-45f2-a4a0-308b206c90f8';
  await startChat(page, 'ollama');
  await page.route('**/api/v1/assistant/chat', route => route.fulfill({ json: { data: {
    provider: 'ollama', model: 'local-synthetic', answer: 'No hay evidencia suficiente para comparar.',
    accountScope: { label: 'Cuenta sintética' }, answerEvidenceIds: [id],
    evidence: {
      currency: 'EUR', period: { startDate: '2026-12-01', endDate: '2026-12-14', temporalStatus: 'open' },
      previousPeriod: { startDate: '2026-11-01', endDate: '2026-11-14', temporalStatus: 'ended' },
      coverage: { nonTransferCount: 2, excludedTransferCount: 1, unconvertedCount: 0 },
      previousCoverage: { nonTransferCount: 0, excludedTransferCount: 0, unconvertedCount: 0 },
      metrics: [{ operation: 'trend', evidenceId: id, unavailable: ['previous-no-observations'],
        observedTrendExpense: { period: 'current', expenseMinor: 0 } }],
    },
  } } }));
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill(query);
  await page.getByRole('checkbox', { name: /Análisis libre/ }).press('Space');
  await page.getByRole('button', { name: 'Consultar en local' }).press('Enter');
  const evidence = page.getByRole('region', { name: 'Evidencia financiera' });
  await expect(evidence).toContainText('Comparación no disponible. El periodo anterior no tiene ingresos o gastos registrados.');
  await expect(evidence).toContainText(/Gasto neto registrado en el periodo analizado: 0,00\s*€/u);
  await expect(evidence).not.toContainText('Diferencia de gasto neto');
  await expect(evidence).not.toContainText('Gasto neto registrado en el periodo anterior');
  await expect(page.getByRole('button', { name: 'Ver evidencia: Comparación de gasto' })).toHaveCount(0);
  await expect(page.getByText('Descargar o imprimir cifras citadas', { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('keyboard follow-up is opt-in and drops the previous context on provider change', async ({ page }) => {
  await startChat(page, 'ollama');
  const continuation = { id: '7d9cec91-e554-4de6-bf09-d1e5ab236eab', operations: ['spending'] };
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/v1/assistant/chat', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: { ...localResult('Gasto observado.', 'Todas').data, continuation } } });
  });
  const input = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  const submit = page.getByRole('button', { name: 'Consultar en local' });
  await input.fill(query);
  await page.getByRole('checkbox', { name: 'Análisis libre local' }).press('Space');
  await submit.press('Enter');
  const follow = page.getByRole('checkbox', { name: 'Continuar el análisis local anterior' });
  await expect(follow).toBeVisible();
  await input.fill('¿Y el mes anterior?');
  await follow.press('Space');
  await submit.press('Enter');
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[0]).not.toHaveProperty('followUp');
  expect(requests[1]).toMatchObject({ analysis: true, followUp: { ...continuation, question: query } });
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await expect(follow).toHaveCount(0);
  await expect(input).toHaveValue('');
  await page.getByLabel('Proveedor de IA').selectOption('ollama');
  await expect(follow).toHaveCount(0);
});
