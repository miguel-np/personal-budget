import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('**/api/v1/assistant/status', (route) =>
    route.fulfill({
      json: {
        selectionRequired: true,
        providers: [
          {
            id: 'openai',
            label: 'OpenAI API',
            status: 'configured',
            configured: true,
            models: [
              {
                id: 'demo',
                status: 'configured',
                capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
                capabilitySupport: { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' },
              },
            ],
          },
        ],
      },
    }),
  );
});

test('personal data requires a new review after editing or cancellation and never auto-retries', async ({ page }) => {
  const sent: unknown[] = [];
  await page.route('**/api/v1/assistant/sharing', (route) => {
    const body = route.request().postDataJSON();
    if (body.confirmed) {
      sent.push(body);
      return route.abort();
    }
    return route.fulfill({
      json: {
        confirmationId: 'demo-id',
        destination: 'example.test',
        total: 0,
        delivered: 0,
        input: body.question,
        instructions: 'Instrucciones fijas',
      },
    });
  });
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await page.getByRole('combobox', { name: 'Modelo', exact: true }).selectOption('demo');
  await page.getByText('Compartir mis datos con OpenAI', { exact: true }).click();
  const question = page.getByLabel('Texto de la consulta personal');
  const review = page.getByRole('button', { name: 'Revisar en local' });
  const approve = page.getByRole('button', { name: 'Autorizar y enviar una vez' });
  await question.fill('Mis gastos son 120 EUR');
  await review.click();
  await expect(approve).toBeVisible();
  await question.fill('Mis gastos son 240 EUR');
  await expect(approve).toHaveCount(0);
  await review.click();
  await page.getByRole('button', { name: 'Descartar revisión' }).click();
  expect(sent).toHaveLength(0);
  await review.click();
  await approve.click();
  await expect(page.getByText(/Entrega incierta/)).toBeVisible();
  await expect(approve).toHaveCount(0);
  expect(sent).toEqual([
    expect.objectContaining({ question: 'Mis gastos son 240 EUR', confirmationId: 'demo-id', model: 'demo' }),
  ]);
});

test('changing fields discards approval and only selected fields are requested for one account', async ({ page }) => {
  const calls: unknown[] = [];
  await page.route('**/api/v1/assistant/sharing/discard', (route) => route.fulfill({ status: 204 }));
  await page.route('**/api/v1/assistant/sharing', (route) => {
    const body = route.request().postDataJSON();
    calls.push(body);
    return route.fulfill({
      json: body.confirmed
        ? { answer: 'Respuesta verificada' }
        : {
            confirmationId: 'draft-' + calls.length,
            destination: 'example.test',
            total: 40,
            delivered: 10,
            input: JSON.stringify(body.fields),
            instructions: 'Instrucciones fijas',
          },
    });
  });
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await page.getByRole('combobox', { name: 'Modelo', exact: true }).selectOption('demo');
  await page.getByText('Compartir mis datos con OpenAI', { exact: true }).click();
  const panel = page.locator('details.personal-sharing').filter({ hasText: 'Compartir mis datos con OpenAI' });
  await panel.getByLabel('Datos que quieres compartir').selectOption('custom');
  await panel.getByRole('checkbox', { name: 'Cuenta sintética', exact: true }).check();
  await panel.getByRole('checkbox', { name: 'Importe y divisa' }).check();
  await panel.getByLabel('Texto de la consulta personal').fill('Revisa el importe');
  const review = panel.getByRole('button', { name: 'Revisar en local' });
  await review.click();
  await expect(panel.getByLabel('Mensaje completo')).toHaveText('["amount"]');
  const discarded = page.waitForRequest('**/api/v1/assistant/sharing/discard');
  await panel.getByRole('checkbox', { name: 'Fecha', exact: true }).check();
  expect((await discarded).postDataJSON()).toEqual({ confirmationId: 'draft-1' });
  const send = panel.getByRole('button', { name: 'Autorizar y enviar una vez' });
  await expect(send).toHaveCount(0);
  await review.click();
  await expect(panel.getByLabel('Mensaje completo')).toHaveText('["date","amount"]');
  await send.click();
  await expect(panel.getByText('Respuesta verificada')).toBeVisible();
  expect(calls).toHaveLength(3);
  expect(calls[2]).toMatchObject({
    confirmed: true,
    confirmationId: 'draft-2',
    fields: ['date', 'amount'],
    accountIds: ['synthetic-account-1'],
  });
});


for (const moveFocus of [false, true]) {
  test('a rejected financial review retains the draft and only restores owned focus: ' + moveFocus, async ({ page }) => {
    let release!: () => void;
    let began!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const sending = new Promise<void>(resolve => { began = resolve; });
    const requests: Record<string, unknown>[] = [];
    let approved = 0;
    await page.route('**/api/v1/assistant/sharing/discard', route => route.fulfill({ status: 204 }));
    await page.route('**/api/v1/assistant/sharing', async route => {
      const body = route.request().postDataJSON(); requests.push(body);
      if (body.confirmed) {
        approved++;
        if (approved === 1) {
          began(); await pending;
          return route.fulfill({ status: 409, json: { error: 'La autorización caducó, ya se usó o cambiaron los datos. Vuelve a revisar.' } });
        }
        return route.fulfill({ json: { answer: 'Respuesta sintética tras la revisión nueva.' } });
      }
      return route.fulfill({ json: { confirmationId: 'draft-' + requests.length, destination: 'example.test',
        total: 1, delivered: 1, input: 'Selección sintética', instructions: 'Instrucciones fijas' } });
    });
    try {
      await page.goto('/assistant');
      await page.getByLabel('Proveedor de IA').selectOption('openai');
      await page.getByRole('combobox', { name: 'Modelo', exact: true }).selectOption('demo');
      await page.getByText('Compartir mis datos con OpenAI', { exact: true }).click();
      const panel = page.locator('details.personal-sharing');
      const question = panel.getByLabel('Texto de la consulta personal');
      await panel.getByLabel('Datos que quieres compartir').selectOption('totals');
      const account = panel.getByRole('checkbox', { name: 'Cuenta sintética', exact: true });
      await account.check();
      await question.fill('Pregunta sintética para mis totales');
      const review = panel.getByRole('button', { name: 'Revisar en local' });
      await review.press('Enter');
      const send = panel.getByRole('button', { name: 'Autorizar y enviar una vez' });
      await send.press('Enter'); await sending;
      const outside = page.getByRole('textbox', { name: 'Pregunta', exact: true });
      if (moveFocus) await outside.focus();
      release();
      await expect(panel.getByRole('alert')).toContainText('Vuelve a revisar.');
      await expect(question).toHaveValue('Pregunta sintética para mis totales');
      await expect(account).toBeChecked();
      await expect(send).toHaveCount(0);
      if (moveFocus) await expect(outside).toBeFocused();
      else await expect(review).toBeFocused();
      expect(approved).toBe(1);
      expect(requests).toHaveLength(2);
      await review.press('Enter');
      await send.press('Enter');
      await expect(panel.getByText('Respuesta sintética tras la revisión nueva.')).toBeVisible();
      expect(requests[3]).toMatchObject({ confirmed: true, confirmationId: 'draft-3', accountIds: ['synthetic-account-1'] });
      expect(approved).toBe(2);
    } finally { release(); }
  });
}
