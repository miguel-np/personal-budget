import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
});

test('provider selection exposes model capabilities and requires cloud confirmation', async ({ page }) => {
  await page.route('**/api/v1/assistant/status', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      enabled: false, status: 'disabled', defaultProvider: null, selectionRequired: true,
      providers: [
        { id: 'ollama', label: 'Ollama local', status: 'disabled', configured: false, models: [], capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false } },
        { id: 'openai', label: 'OpenAI API', status: 'not_configured', configured: false, models: [{ id: 'synthetic-openai-model', status: 'configured', capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false }, capabilitySupport: { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' } }], capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false } },
      ],
    }),
  }));
  await page.goto('/assistant');
  await expect(page.getByLabel('Proveedor de IA')).toHaveValue('');
  await expect(page.locator('select').first().locator('option[value="openai"]')).toHaveText('OpenAI API · Sin configurar');
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await expect(page.getByLabel('Modelo')).toHaveValue('');
  await page.getByLabel('Modelo').selectOption('synthetic-openai-model');
  const capabilities = page.getByText('Capacidades del modelo', { exact: true });
  await capabilities.focus();
  await capabilities.press('Enter');
  await expect(page.getByText('Capacidades del modelo: texto disponible; streaming no disponible en el adaptador; salida estructurada no disponible en el adaptador; herramientas no disponible en el adaptador.')).toBeVisible();
  await expect(page.getByLabel(/Confirmo que este texto es público o sintético/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enviar consulta a OpenAI' })).toBeDisabled();
});

test('OpenAI previews and sends the same text and requires fresh confirmation after editing', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: {
    selectionRequired: true,
    providers: [{
      id: 'openai', label: 'OpenAI API', status: 'configured', configured: true,
      models: [{ id: 'synthetic-model', status: 'configured', capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false }, capabilitySupport: { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' } }],
    }],
  } }));
  await page.route('**/api/v1/assistant/chat', (route) => route.fulfill({ json: {
    data: { provider: 'openai', answer: 'Respuesta sintética', model: 'synthetic-model' },
  } }));
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await page.getByLabel('Modelo').selectOption('synthetic-model');
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  const preview = page.getByRole('region', { name: 'Antes de enviar a OpenAI' });
  const confirm = preview.getByRole('checkbox');
  const submit = page.getByRole('button', { name: 'Enviar consulta a OpenAI', exact: true });
  await question.fill('  ¿Qué es un presupuesto?  ');
  const skipLink = page.getByRole('link', { name: 'Saltar al contenido principal' });
  await skipLink.focus();
  await expect(skipLink).toBeInViewport();
  await question.focus();
  await expect(skipLink).not.toBeInViewport();

  await expect(preview.getByText('¿Qué es un presupuesto?', { exact: true })).toBeVisible();
  expect(await preview.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await confirm.check();
  await question.fill('  ¿Qué es el ahorro?  ');
  await expect(confirm).not.toBeChecked();
  await expect(submit).toBeDisabled();
  await confirm.check();
  const request = page.waitForRequest('**/api/v1/assistant/chat');
  await submit.click();
  const payload = (await request).postDataJSON();
  expect(payload).toMatchObject({ provider: 'openai', model: 'synthetic-model', question: '¿Qué es el ahorro?' });
  await expect(confirm).not.toBeChecked();
});

test('SearXNG preview keeps the query separate and invalidates affected consent', async ({ page }) => {
  await page.route('**/api/v1/assistant/web-search/status', (route) => route.fulfill({ json: {
    enabled: true, provider: 'SearXNG', explicitConsentRequired: true, toolCallingRequired: true, maximumResults: 5,
  } }));
  await page.goto('/assistant');
  const query = page.getByLabel('Consulta exacta que se enviará');
  const preview = page.getByRole('region', { name: 'Antes de enviar a SearXNG' });
  await query.fill('  estadísticas públicas  ');
  await expect(preview.getByText('estadísticas públicas', { exact: true })).toBeVisible();
  await expect(preview.getByText(/No se adjuntan datos de tu presupuesto/)).toBeVisible();
  const confirm = preview.getByRole('checkbox');
  await confirm.check();
  await page.getByLabel(/Dominios oficiales permitidos/).fill('boe.es');
  await expect(confirm).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Buscar y sintetizar fuentes' })).toBeDisabled();
});
