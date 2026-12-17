import { expect, test } from '@playwright/test';

test('confirms public planning and local calculation separately at 320px', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  const model = 'public-synthetic';
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { providers: [
    { id: 'openai', label: 'OpenAI API', status: 'configured', configured: true, capabilities,
      models: [{ id: model, status: 'configured', capabilities, capabilitySupport: {} }] },
  ] } }));
  const plan = { version: 1, operations: ['trend'] };
  const publicRequests: Record<string, unknown>[] = [];
  const localRequests: Record<string, unknown>[] = [];
  const accountScope = { mode: 'selected', label: 'Cuenta sintética A', accountNames: ['Cuenta sintética A'], accountIds: ['a'] };
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    publicRequests.push(body);
    await route.fulfill({ json: body.confirmed ? { plan } : { preview: { model, input: 'Compare spending across two periods.' } } });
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
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await page.getByLabel('Modelo').selectOption(model);
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('Texto privado que no se envía');
  await page.getByText('Preparar un plan público con OpenAI y calcular en local', { exact: true }).click();
  await page.getByLabel('Operación de interés').selectOption('trend');
  await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
  await expect(page.getByText('Contenido para https://api.openai.com/v1/responses')).toBeVisible();
  expect(publicRequests).toEqual([{ provider: 'openai', model, goal: 'trend', confirmed: false }]);
  expect(localRequests).toHaveLength(0);
  await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
  await expect(page.getByText('Operaciones propuestas por OpenAI')).toBeVisible();
  expect(publicRequests).toEqual([publicRequests[0], { provider: 'openai', model, goal: 'trend', confirmed: true }]);
  expect(localRequests).toHaveLength(0);
  const review = page.getByRole('button', { name: 'Revisar cuentas y fechas' });
  await review.press('Enter');
  await expect(page.getByText('Cuenta sintética A', { exact: true })).toBeVisible();
  await expect(page.getByText('Periodo anterior', { exact: true })).toBeVisible();
  expect(localRequests[0]).toMatchObject({ confirmed: false });
  await page.getByLabel('Mes de cálculo local').fill('2026-11');
  await expect(page.getByRole('button', { name: 'Confirmar y calcular en local' })).toHaveCount(0);
  await review.press('Enter');
  await page.getByRole('button', { name: 'Confirmar y calcular en local' }).press('Enter');
  const evidence = page.getByRole('region', { name: 'Evidencia financiera' });
  await expect(evidence).toContainText('Cuenta sintética A');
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
