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
  await expect(page.getByText('Capacidades del modelo: texto disponible; streaming no disponible en el adaptador; salida estructurada no disponible en el adaptador; herramientas no disponible en el adaptador.')).toBeVisible();
  await expect(page.getByLabel(/Confirmo que la pregunta contiene únicamente información pública/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Consultar' })).toBeDisabled();
});
