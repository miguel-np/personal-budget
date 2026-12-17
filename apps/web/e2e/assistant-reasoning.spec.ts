import { expect, test } from '@playwright/test';

test('previews optional reasoning effort and expires its consent without sending', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 900 });
  const now = new Date('2026-12-14T12:00:00Z');
  await page.clock.install({ time: now });
  const model = 'public-synthetic';
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { providers: [
    { id: 'openai', label: 'OpenAI API', status: 'configured', configured: true, capabilities,
      models: [{ id: model, status: 'configured', capabilities, capabilitySupport: {} }] },
  ] } }));
  const probeRequests: Record<string, unknown>[] = [];
  const chatRequests: Record<string, unknown>[] = [];
  await page.route('**/api/v1/assistant/check-effort', async route => {
    const body = route.request().postDataJSON();
    probeRequests.push(body);
    await route.fulfill({ json: { levels: [{ effort: 'low', expiresAt: now.getTime() + 60_000 }] } });
  });
  await page.route('**/api/v1/assistant/chat', async route => {
    chatRequests.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: { provider: 'openai', model, answer: 'Respuesta pública.' } } });
  });
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await page.getByLabel('Modelo').selectOption(model);
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  await question.fill('¿Qué significa interés compuesto?');
  const consent = page.getByRole('checkbox', { name: /Confirmo que este texto/ });
  await consent.check();
  await page.getByText('Esfuerzo de razonamiento de OpenAI', { exact: true }).click();
  await expect(page.getByText(/Destino: OpenAI \(api.openai.com\/v1\/responses\)/)).toBeVisible();
  expect(probeRequests).toHaveLength(0);
  await page.getByRole('button', { name: 'Enviar prueba sintética a OpenAI' }).press('Enter');
  await expect(page.getByText(/Nivel comprobado/)).toBeVisible();
  expect(probeRequests).toEqual([{ provider: 'openai', model, effort: 'low', confirmed: true }]);
  await expect(consent).not.toBeChecked();
  const level = page.getByLabel('Esfuerzo para la pregunta pública');
  await level.selectOption('low');
  await expect(page.getByText(/Esfuerzo enviado: Bajo \(low\)/)).toBeVisible();
  await consent.check();
  const send = page.getByRole('button', { name: 'Enviar consulta a OpenAI' });
  await send.press('Enter');
  await expect(page.getByText('Respuesta pública.')).toBeVisible();
  expect(chatRequests[0]).toMatchObject({ model, effort: 'low', question: '¿Qué significa interés compuesto?' });
  await consent.check();
  await page.clock.fastForward(61_000);
  await expect(level).toHaveValue('');
  await expect(level.getByRole('option', { name: 'Bajo' })).toHaveCount(0);
  await expect(consent).not.toBeChecked();
  await expect(send).toBeDisabled();
  await expect(page.getByText(/Esfuerzo enviado: Bajo/)).toHaveCount(0);
  expect(chatRequests).toHaveLength(1);
  expect(probeRequests).toHaveLength(1);
  await expect(question).toHaveValue('¿Qué significa interés compuesto?');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
