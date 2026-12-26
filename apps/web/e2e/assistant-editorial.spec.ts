import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const modelCapabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
const capabilitySupport = { streaming: 'unsupported', structuredOutput: 'unsupported', toolCalling: 'unsupported' };
const providers = {
  providers: [
    { id: 'ollama', label: 'Ollama local', status: 'available', configured: true,
      models: [{ id: 'local-synthetic', status: 'available', capabilities: modelCapabilities, capabilitySupport }] },
    { id: 'openai', label: 'OpenAI API', status: 'configured', configured: true,
      models: [{ id: 'public-synthetic', status: 'configured', capabilities: modelCapabilities, capabilitySupport }] },
  ],
};
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('offers mode-specific question ideas without sending or replacing a draft', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: providers }));
  const submissions: string[] = [];
  await page.route('**/api/v1/assistant/**', async route => {
    if (route.request().method() === 'POST') {
      submissions.push(route.request().url());
      await route.abort();
    } else await route.fallback();
  });
  await page.goto('/assistant');
  const composer = page.locator('.assistant-composer');
  const provider = composer.getByLabel('Proveedor de IA');
  const question = composer.getByRole('textbox', { name: 'Pregunta', exact: true });
  const ideas = composer.getByText('Ideas para empezar', { exact: true });
  const localIdea = composer.getByRole('button', { name: '¿Cuánto ahorré en el periodo elegido?', exact: true });
  const publicIdea = composer.getByRole('button', { name: '¿Qué es un fondo de emergencia?', exact: true });
  await expect(provider).toHaveValue('');
  await expect(ideas).toHaveCount(0);
  await provider.selectOption('ollama');
  const model = composer.getByLabel('Modelo');
  await expect(model).toHaveValue('');
  await expect(ideas).toHaveCount(0);
  await model.selectOption('local-synthetic');
  await expect(ideas).toBeVisible();
  await expect(localIdea).toBeHidden();
  await ideas.press('Enter');
  await expect(ideas).toBeFocused();
  await expect(publicIdea).toHaveCount(0);
  await expect.poll(() => localIdea.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await localIdea.press('Enter');
  await expect(question).toHaveValue('¿Cuánto ahorré en el periodo elegido?');
  await expect(question).toBeFocused();
  await expect(ideas).toHaveCount(0);
  await question.fill('Mi borrador privado');
  await provider.selectOption('openai');
  await expect(model).toHaveValue('');
  await expect(question).toHaveValue('');
  await model.selectOption('public-synthetic');
  await expect(ideas).toBeVisible();
  await expect(publicIdea).toBeHidden();
  await ideas.press('Enter');
  await expect(localIdea).toHaveCount(0);
  for (const width of [320, 768, 1280]) {
    await page.setViewportSize({ width, height: 640 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await publicIdea.press('Enter');
  await expect(question).toHaveValue('¿Qué es un fondo de emergencia?');
  await expect(question).toBeFocused();
  const preview = composer.getByRole('region', { name: 'Antes de enviar a OpenAI' });
  await expect(preview).toContainText('¿Qué es un fondo de emergencia?');
  await expect(preview).not.toContainText('Mi borrador privado');
  await expect(preview.getByRole('checkbox')).not.toBeChecked();
  const send = composer.getByRole('button', { name: 'Enviar consulta a OpenAI' });
  await expect(send).toBeDisabled();
  await provider.selectOption('ollama');
  await model.selectOption('local-synthetic');
  await expect(question).toHaveValue('Mi borrador privado');
  await expect(ideas).toHaveCount(0);
  await provider.selectOption('openai');
  await model.selectOption('public-synthetic');
  await expect(question).toHaveValue('¿Qué es un fondo de emergencia?');
  await expect(ideas).toHaveCount(0);
  await preview.getByRole('checkbox').check();
  await question.fill('');
  await expect(preview.getByRole('checkbox')).not.toBeChecked();
  await ideas.press('Space');
  await publicIdea.press('Enter');
  await expect(preview.getByRole('checkbox')).not.toBeChecked();
  await expect(send).toBeDisabled();
  expect(submissions).toEqual([]);
});

test('shows separate API billing before approving an OpenAI consultation', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: providers }));
  await page.goto('/assistant');
  const provider = page.getByLabel('Proveedor de IA');
  await provider.selectOption('openai');
  await page.getByLabel('Modelo').selectOption('public-synthetic');
  const preview = page.getByRole('region', { name: 'Antes de enviar a OpenAI' });
  await expect(preview.getByText('OpenAI factura la API por separado', { exact: false })).toBeVisible();
  await expect(preview.getByRole('checkbox')).toHaveAccessibleDescription(/no estima el precio/);
  await expect(preview.getByRole('checkbox')).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Enviar consulta a OpenAI' })).toBeDisabled();
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await provider.selectOption('ollama');
  await expect(page.getByText('OpenAI factura la API por separado', { exact: false })).toHaveCount(0);
});

test('private and public drafts stay separate while switching providers', async ({ page }) => {
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: providers }));
  await page.goto('/assistant');
  const provider = page.getByLabel('Proveedor de IA');
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  await provider.selectOption('ollama');
  await question.fill('¿Qué gastos de mi presupuesto cambiaron?');
  await provider.selectOption('openai');
  await page.getByLabel('Modelo').selectOption('public-synthetic');
  await expect(question).toHaveValue('');
  await expect(page.getByRole('region', { name: 'Antes de enviar a OpenAI' })).not.toContainText('mi presupuesto cambiaron');
  await question.fill('¿Qué es una estimación?');
  await page.getByRole('region', { name: 'Antes de enviar a OpenAI' }).getByRole('checkbox').check();
  await provider.selectOption('ollama');
  await expect(question).toHaveValue('¿Qué gastos de mi presupuesto cambiaron?');
  await provider.selectOption('openai');
  await expect(question).toHaveValue('¿Qué es una estimación?');
  await expect(page.getByRole('region', { name: 'Antes de enviar a OpenAI' }).getByRole('checkbox')).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Enviar consulta a OpenAI' })).toBeDisabled();
});

test('the local answer names its model and links to calculated scope and amounts', async ({ page }) => {
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: providers }));
  await page.route('**/api/v1/assistant/chat', (route) => route.fulfill({ json: { data: {
    provider: 'ollama', model: 'local-synthetic', answer: 'Explicación sintética.\n\nSegundo párrafo.',
    accountScope: { label: 'Cuentas sintéticas seleccionadas' },
    summary: { currency: 'EUR', startDate: '2026-09-01', endDate: '2026-09-30',
      incomeMinor: 75000, expenseMinor: 50000, savingsMinor: 25000, savingsRatePercent: 33.3,
      transactionCount: 6, excludedTransferCount: 2, unconvertedTransactionCount: 0, warnings: [], expensesByCategory: [] },
  } } }));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('ollama');
  await page.getByLabel('Modelo').selectOption('local-synthetic');
  await page.getByLabel('Mes a analizar').fill('2026-09');
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('¿Cuánto ahorré?');
  await page.getByRole('button', { name: 'Consultar en local' }).click();
  await expect(page.getByRole('heading', { name: 'Explicación local' })).toBeFocused();
  await expect(page.getByText('Modelo que respondió: local-synthetic.')).toBeVisible();
  await page.getByRole('link', { name: 'Ver importes calculados' }).click();
  await expect(page.getByRole('heading', { name: 'Importes calculados por la aplicación' })).toBeFocused();
  await expect(page.locator('.assistant-financial-period')).toContainText('Cuentas sintéticas seleccionadas');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await page.getByLabel('Mes a analizar').fill('2026-08');
  await expect(page.getByRole('heading', { name: 'Explicación local' })).toHaveCount(0);
});

test('provider status has a recoverable error without choosing a fallback', async ({ page }) => {
  let available = false;
  await page.route('**/api/v1/assistant/status', (route) => available
    ? route.fulfill({ json: providers })
    : route.fulfill({ status: 503, json: { error: { message: 'Servicio temporalmente no disponible.' } } }));
  await page.goto('/assistant');
  await expect(page.locator('.assistant-composer').getByRole('alert')).toContainText('No se pudo consultar la disponibilidad');
  available = true;
  await page.getByRole('button', { name: 'Reintentar proveedores' }).click();
  await expect(page.getByLabel('Proveedor de IA')).toBeEnabled();
  await expect(page.getByLabel('Proveedor de IA')).toHaveValue('');
});

test('changing fiscal context resets the one-use external search consent', async ({ page }) => {
  await page.route('**/api/v1/assistant/web-search/status', (route) => route.fulfill({ json: {
    enabled: true, provider: 'SearXNG', explicitConsentRequired: true, toolCallingRequired: true, maximumResults: 5,
  } }));
  await page.goto('/assistant');
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
  await page.getByText('Preguntar o buscar información', { exact: true }).press('Enter');
  await page.getByRole('link', { name: 'Buscar fuentes públicas' }).click();
  await expect(page.getByRole('heading', { name: 'Buscar y contrastar fuentes' })).toBeFocused();
  await page.getByLabel('Tipo de investigación').selectOption('tax');
  await page.getByLabel('Consulta exacta que se enviará').fill('fuentes oficiales IRPF');
  const confirmation = page.getByRole('region', { name: 'Antes de enviar a SearXNG' }).getByRole('checkbox');
  await confirmation.check();
  await page.getByLabel('Jurisdicción principal (no se infiere)').fill('España');
  await expect(confirmation).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Buscar y sintetizar fuentes' })).toBeDisabled();
});

test('local chat compares the same elapsed days without accepting future months', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.setFixedTime(new Date(2026, 2, 31, 12));
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: providers }));
  await page.route('**/api/v1/assistant/chat', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { provider: 'ollama', model: 'local-synthetic', answer: 'Respuesta sintética.' } } });
  });
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('ollama');
  await page.getByLabel('Modelo').selectOption('local-synthetic');
  const month = page.getByLabel('Mes a analizar');
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('¿Cuánto ahorré?');
  const send = page.getByRole('button', { name: 'Consultar en local' });
  await send.press('Enter');
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({
    startDate: '2026-03-01', endDate: '2026-03-28',
    previousStartDate: '2026-02-01', previousEndDate: '2026-02-28',
  });
  await expect(month).toHaveAccessibleDescription('Mes en curso: se comparan los mismos días en ambos meses, hasta el 28.');
  await month.fill('2026-04');
  await expect(send).toBeDisabled();
  await send.press('Enter');
  expect(requests).toHaveLength(1);
  await month.fill('2026-02');
  await send.press('Enter');
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toMatchObject({
    startDate: '2026-02-01', endDate: '2026-02-28',
    previousStartDate: '2026-01-01', previousEndDate: '2026-01-31',
  });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('local chat explains why comparison is unavailable without treating missing activity as zero', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: providers }));
  await page.route('**/api/v1/assistant/chat', (route) => route.fulfill({ json: { data: {
    provider: 'ollama', model: 'local-synthetic', answer: 'Explicación sintética.',
    comparisonUnavailable: 'no-activity',
    summary: { currency: 'EUR', startDate: '2026-09-01', endDate: '2026-09-30',
      incomeMinor: 75000, expenseMinor: 50000, savingsMinor: 25000, savingsRatePercent: 33.3,
      transactionCount: 6, excludedTransferCount: 2, unconvertedTransactionCount: 0, warnings: [], expensesByCategory: [] },
  } } }));
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('ollama');
  await page.getByLabel('Modelo').selectOption('local-synthetic');
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('¿Qué cambió en mi gasto?');
  await page.getByRole('button', { name: 'Consultar en local' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'No se pueden comparar los periodos' })).toBeVisible();
  await expect(page.getByText('Eso no significa que el gasto fuera cero.', { exact: false })).toBeVisible();
  await expect(page.getByText('Gasto anterior:', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Importes calculados por la aplicación' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

for (const state of ['empty', 'unconverted', 'partial', 'observed-zero'] as const) {
  test('local chat distinguishes primary coverage: ' + state, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const transactionCount = state === 'empty' ? 0 : state === 'partial' ? 2 : 1;
    const unconvertedTransactionCount = state === 'unconverted' || state === 'partial' ? 1 : 0;
    await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: providers }));
    await page.route('**/api/v1/assistant/chat', (route) => route.fulfill({ json: { data: {
      provider: 'ollama', model: 'local-synthetic', answer: 'Explicación sintética.',
      summary: { currency: 'EUR', startDate: '2026-09-01', endDate: '2026-09-30',
        incomeMinor: state === 'observed-zero' || state === 'partial' ? 75000 : 0,
        expenseMinor: 0, savingsMinor: state === 'observed-zero' || state === 'partial' ? 75000 : 0,
        savingsRatePercent: state === 'observed-zero' || state === 'partial' ? 100 : null,
        transactionCount, excludedTransferCount: 0, unconvertedTransactionCount, warnings: [], expensesByCategory: [] },
    } } }));
    await page.goto('/assistant');
    await page.getByLabel('Proveedor de IA').selectOption('ollama');
    await page.getByLabel('Modelo').selectOption('local-synthetic');
    await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('¿Qué gastos registré?');
    await page.getByRole('button', { name: 'Consultar en local' }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Explicación local' })).toBeFocused();
    await page.getByRole('link', { name: 'Ver importes calculados' }).press('Enter');
    const panel = page.getByRole('region', { name: 'Importes calculados por la aplicación' });
    await expect(panel.getByRole('heading', { name: 'Importes calculados por la aplicación' })).toBeFocused();
    const figures = panel.locator('.assistant-stats');
    if (state === 'empty' || state === 'unconverted') {
      await expect(figures).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Gastos por categoría' })).toHaveCount(0);
      await expect(panel.getByRole('heading', {
        name: state === 'empty' ? 'No hay ingresos ni gastos registrados' : 'No hay importes consolidados',
      })).toBeVisible();
    } else {
      await expect(figures.getByText('0,00 €', { exact: true })).toBeVisible();
    }
    await expect(panel.getByText('Importes parciales', { exact: true })).toHaveCount(state === 'partial' ? 1 : 0);
    const recovery = panel.getByRole('link', { name: 'Revisar divisas y conversiones' });
    if (unconvertedTransactionCount) {
      await expect(recovery).toHaveAttribute('href', '/settings#settings-currency');
    } else {
      await expect(recovery).toHaveCount(0);
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    if (state === 'partial') {
      await expect(figures).not.toContainText('100 % de ahorro');
      await recovery.press('Enter');
      await expect(page.getByRole('heading', { name: 'Divisa de análisis y conversiones' })).toBeFocused();
    }
  });
}

test('keeps the first comparison above the fold and reveals optional tasks on demand', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const actions: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') actions.push(request.url());
  });
  await page.goto('/assistant');
  await expect(page.getByRole('heading', { name: 'Asistente financiero', exact: true })).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1, name: 'Asistente financiero' })).toBeVisible();
  const spending = page.getByRole('region', { name: '¿En qué cambió mi gasto?' });
  await expect(spending.getByLabel('Mes a comparar')).toBeInViewport({ ratio: 0.99 });
  await expect(spending.getByRole('button', { name: 'Comparar gasto' })).toBeInViewport({ ratio: 0.99 });
  const summary = page.getByText('Ir a una tarea o consulta', { exact: true });
  const nav = page.getByRole('navigation', { name: 'En el asistente' });
  await expect(nav).toHaveCount(0);
  await expect.poll(() => summary.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await summary.press('Enter');
  await expect(summary).toBeFocused();
  await expect(nav.getByRole('link')).toHaveCount(3);
  await expect(nav.getByText('Estas tareas no envían tus datos fuera del equipo.')).toBeVisible();
  const externalNotice = nav.getByText('Si usas un servicio externo, podrás revisar qué se enviará antes de decidir.');
  await expect(externalNotice).toBeHidden();
  const planning = nav.getByText('Planificar mi dinero', { exact: true });
  const questions = nav.getByText('Preguntar o buscar información', { exact: true });
  for (const toggle of [planning, questions]) {
    const size = await toggle.boundingBox();
    expect(size?.width).toBeGreaterThanOrEqual(44);
    expect(size?.height).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press('Tab');
  await expect(nav.getByRole('link', { name: 'Comparar mis gastos' })).toBeFocused();
  const destinations = [
    ['Comparar mis gastos', 'assistant-spending-heading', null],
    ['Revisar el mes', 'assistant-review-task-heading', null],
    ['Encontrar cargos que se repiten', 'assistant-recurring-heading', null],
    ['Revisar presupuesto', 'assistant-budget-heading', planning],
    ['Revisar objetivo', 'assistant-goal-heading', planning],
    ['Planificar deudas', 'assistant-debt-heading', planning],
    ['Explorar ingresos extra', 'assistant-extra-income-heading', planning],
    ['Hacer una pregunta', 'assistant-consultation', questions],
    ['Buscar fuentes públicas', 'web-research-heading', questions],
  ] as const;
  for (const [label, id, group] of destinations) {
    if (group && !await group.evaluate((element) => (element.parentElement as HTMLDetailsElement).open)) await group.press('Enter');
    const link = nav.getByRole('link', { name: label, exact: true });
    await expect(link).toHaveAttribute('href', '#' + id);
    await expect.poll(() => link.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    await link.press('Enter');
    const target = page.locator('#' + id);
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport({ ratio: 0.99 });
  }
  await expect(externalNotice).toBeVisible();
  await summary.press('Space');
  await expect(summary).toBeFocused();
  await expect(nav).toHaveCount(0);
  await summary.press('Enter');
  await expect(nav.getByRole('link')).toHaveCount(9);
  await expect(nav.getByRole('link', { name: 'Buscar fuentes públicas' })).toBeVisible();
  await questions.press('Enter');
  await expect(externalNotice).toBeHidden();
  await expect(nav.getByRole('link')).toHaveCount(7);

  for (const [, id] of destinations) {
    await page.goto('about:blank');
    await page.goto('/assistant#' + id);
    const target = page.locator('#' + id);
    await expect(target).toBeInViewport({ ratio: 0.99 });
  }
  expect(actions).toEqual([]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

for (const width of [320, 768, 1280]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`local chat marks unclassified inflow figures as partial at ${width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: providers }));
      const submissions: unknown[] = [];
      const external: string[] = [];
      page.on('request', request => {
        if (/^https?:/u.test(request.url()) && new URL(request.url()).hostname !== '127.0.0.1') external.push(request.url());
      });
      await page.route('**/api/v1/assistant/chat', route => {
        submissions.push(route.request().postDataJSON());
        return route.fulfill({ json: { data: {
          provider: 'ollama', model: 'local-synthetic', answer: 'Explicación sintética.',
          comparisonUnavailable: 'unclassified-inflow',
          summary: { currency: 'EUR', startDate: '2026-09-01', endDate: '2026-09-30',
            incomeMinor: 75000, expenseMinor: 50000, savingsMinor: 25000, savingsRatePercent: 33.3,
            unclassifiedInflowMinor: 10000, transactionCount: 6, excludedTransferCount: 2,
            unconvertedTransactionCount: 0, warnings: ['Hay entradas positivas sin categoría; no se contabilizan como ingresos hasta clasificarlas.'], expensesByCategory: [] },
        } } });
      });
      await page.goto('/assistant');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.getByLabel('Proveedor de IA').selectOption('ollama');
      await page.getByLabel('Modelo').selectOption('local-synthetic');
      await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('¿Qué cambió en mi gasto?');
      await page.getByRole('button', { name: 'Consultar en local' }).press('Enter');
      await expect(page.getByRole('heading', { name: 'Explicación local' })).toBeFocused();
      await page.getByRole('link', { name: 'Ver importes calculados' }).press('Enter');
      const panel = page.getByRole('region', { name: 'Importes calculados por la aplicación' });
      await expect(panel.getByRole('heading')).toBeFocused();
      const partial = panel.locator('.assistant-privacy-note');
      await expect(partial).toContainText('Importes parciales');
      await expect(partial).toContainText(/entradas positivas sin categoría/u);
      await expect(panel.locator('.assistant-stats')).toContainText(/750,00\s*€/u);
      await expect(panel.locator('.assistant-stats')).toContainText(/250,00\s*€/u);
      await expect(panel.locator('.assistant-stats')).not.toContainText(/33,3\s*%/u);
      await expect(page.getByRole('heading', { name: 'No se pueden comparar los periodos' })).toBeVisible();
      await expect(page.getByText('No se comparan los periodos porque hay entradas positivas sin categoría en al menos uno de ellos.', { exact: true })).toBeVisible();
      await expect(page.getByText('Gasto anterior:', { exact: false })).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(submissions).toHaveLength(1);
      expect(external).toEqual([]);
    });
  }
}
