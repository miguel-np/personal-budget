import { expect, test } from '@playwright/test';

test('lowering the public token limit updates the preview and invalidates consent', async ({ page }) => {
  const model = 'public-synthetic';
  const provider = 'openai';
  const requests: unknown[] = [];
  await page.setViewportSize({ width: 320, height: 900 });
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { providers: [{
    id: provider, label: 'OpenAI', status: 'configured', configured: true,
    models: [{ id: model, status: 'configured', capabilities: { textGeneration: true }, capabilitySupport: {} }],
  }] } }));
  await page.route('**/api/v1/assistant/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { provider, model, answer: 'Respuesta pública.' } } });
  });
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption(provider);
  await page.getByLabel('Modelo').selectOption(model);
  const question = '¿Qué significa interés compuesto?';
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill(question);
  const consent = page.getByRole('checkbox', { name: /Confirmo que este texto/ });
  await consent.check();
  await page.getByLabel('Máximo de tokens de respuesta').selectOption('256');
  await expect(consent).not.toBeChecked();
  await expect(page.getByText(/Máximo de salida: 256 tokens/)).toBeVisible();
  expect(requests).toHaveLength(0);
  await consent.check();
  await page.getByRole('button', { name: 'Enviar consulta a OpenAI' }).press('Enter');
  await expect(page.getByText('Respuesta pública.')).toBeVisible();
  expect(requests).toEqual([{ provider, model, maxOutputTokens: 256, question, publicDataConfirmed: true }]);
});
