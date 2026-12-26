import type { Page } from '@playwright/test';

export const model = 'public-synthetic';
export const confirmationId = 'c0c47146-c783-4066-823d-3cfa3d54b317';
export async function openHybrid(page: Page, today = '2026-12-14T12:00:00Z', width = 320) {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(new Date(today));
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { providers: [
    { id: 'openai', label: 'OpenAI API', status: 'configured', configured: true, capabilities,
      models: [{ id: model, status: 'configured', capabilities, capabilitySupport: {} }] },
  ] } }));
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await page.getByLabel('Modelo').selectOption(model);
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('Texto privado que no se envía');
  await page.getByText('Preparar un plan público con OpenAI o usar una plantilla local', { exact: true }).click();
}
