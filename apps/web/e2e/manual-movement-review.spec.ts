import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

test.beforeEach(async ({ request }) => {
  await request.post(fixture + '/__test__/reset');
});

async function openExpense(page: Page) {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Registrar gasto', exact: true }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Registrar gasto', exact: true })).toBeVisible();
  const amount = page.getByRole('textbox', { name: 'Importe (EUR)' });
  const concept = page.getByRole('textbox', { name: 'Concepto' });
  await concept.fill('Gasto sintético');
  return {
    amount, concept,
    preview: page.getByRole('button', { name: 'Previsualizar', exact: true }),
    approve: page.getByRole('button', { name: 'Confirmar y registrar' }),
    cancel: page.getByRole('button', { name: 'Cancelar', exact: true }),
    done: page.getByText('Previsualización calculada. Los cambios se guardarán cuando confirmes.', { exact: true }),
    totals: page.getByText(/^Previsualización:/),
  };
}

test('invalid amount retains its help and describes the error; Cancelar returns keyboard focus', async ({ page, request }) => {
  const ui = await openExpense(page);
  await ui.amount.fill('12,50');
  await ui.preview.press('Enter');
  await expect(ui.amount).toHaveAttribute('aria-invalid', 'true');
  await expect(ui.amount).toHaveAccessibleDescription(/Los gastos usan importes negativos.*introduce un importe negativo/s);
  await ui.amount.fill('-12,50');
  await expect(ui.amount).not.toHaveAttribute('aria-invalid', 'true');
  await expect(ui.amount).toHaveAccessibleDescription(/Los gastos usan importes negativos/);
  await ui.preview.press('Enter');
  await expect(ui.done).toBeVisible();
  await ui.cancel.press('Enter');
  await expect(ui.preview).toBeFocused();
  await expect(ui.approve).toHaveCount(0);
  await expect(ui.done).toHaveCount(0);
  await expect(ui.totals).toHaveCount(0);
  await expect(page.getByText(/Previsualización cancelada/)).toBeVisible();
  const state = await (await request.get(fixture + '/__test__/state')).json();
  expect(state.commitCount).toBe(0);
});

test('editing removes all old feedback; a fresh explicit confirmation writes the reviewed payload once', async ({ page, request }) => {
  const ui = await openExpense(page);
  await ui.amount.fill('-12,50');
  await ui.preview.press('Enter');
  await expect(ui.done).toBeVisible();
  await expect(page.getByText(/Importe:\s*-12,50\s*€/)).toBeVisible();
  await expect(page.getByText(/Cuenta destino:\s*Cuenta sintética/)).toBeVisible();
  await expect(page.getByText(/Divisa:\s*EUR/)).toBeVisible();
  await expect(page.getByText(/Concepto:\s*Gasto sintético/)).toBeVisible();

  await ui.amount.fill('-19,80');
  await ui.concept.fill('A'.repeat(200));
  await expect(ui.approve).toHaveCount(0);
  await expect(ui.done).toHaveCount(0);
  await expect(ui.totals).toHaveCount(0);
  await expect(page.getByText(/Importe:\s*-12,50\s*€/)).toHaveCount(0);
  await expect(ui.amount).toHaveValue('-19,80');

  await ui.preview.press('Enter');
  await expect(page.getByText(/Importe:\s*-19,80\s*€/)).toBeVisible();
  await expect(page.getByText('A'.repeat(200))).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await ui.approve.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.movement-operation-notice')).toContainText('Movimiento confirmado');
  const state = await (await request.get(fixture + '/__test__/state')).json();
  expect(state.commitCount).toBe(1);
  expect(state.lastImportCommit).toEqual(state.lastImportPreview);
  expect(state.lastImportCommit).toMatchObject({
    accountId: 'synthetic-account-1',
    records: [{ amount: -1980, payee_name: 'A'.repeat(200) }],
  });
});

for (const outcome of ['success after edit', 'failure after edit', 'success after cancel'] as const) {
  test('a late ' + outcome + ' does not restore an obsolete preview', async ({ page, request }) => {
    const ui = await openExpense(page);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/v1/import/preview', async (route) => {
      await held;
      await route.fulfill(outcome === 'failure after edit'
        ? { status: 503, json: { error: { message: 'Respuesta antigua de prueba' } } }
        : { json: { data: { added: 5, updated: 0, errors: 0, submitted: 1, dryRun: true } } });
    });
    try {
      await ui.amount.fill('-12,50');
      const started = page.waitForRequest('**/api/v1/import/preview');
      await ui.preview.press('Enter');
      await started;
      if (outcome === 'success after cancel') {
        await ui.cancel.press('Enter');
        await expect(ui.preview).toBeFocused();
      } else {
        await ui.concept.fill('Concepto actualizado');
        await expect(ui.preview).toBeEnabled();
      }

      const response = page.waitForResponse('**/api/v1/import/preview');
      release();
      await (await response).finished();
      // Let the response handler and any resulting render run before asserting absence.
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await expect(ui.approve).toHaveCount(0);
      await expect(ui.done).toHaveCount(0);
      await expect(ui.totals).toHaveCount(0);
      await expect(page.getByText('Respuesta antigua de prueba')).toHaveCount(0);
      if (outcome === 'success after cancel') {
        await expect(page.getByText(/Previsualización cancelada/)).toBeVisible();
      } else {
        await expect(ui.concept).toHaveValue('Concepto actualizado');
      }
      const state = await (await request.get(fixture + '/__test__/state')).json();
      expect(state.commitCount).toBe(0);
    } finally {
      release();
    }
  });
}

test('a failed replacement preview does not leave the previous result visible', async ({ page, request }) => {
  const ui = await openExpense(page);
  await ui.amount.fill('-12,50');
  await ui.preview.press('Enter');
  await expect(ui.done).toBeVisible();
  await page.route('**/api/v1/import/preview', (route) => route.fulfill({
    status: 503,
    json: { error: { message: 'No se pudo obtener esta previsualización.' } },
  }));
  await ui.preview.press('Enter');
  await expect(page.getByRole('alert')).toContainText('No se pudo obtener esta previsualización.');
  await expect(ui.done).toHaveCount(0);
  await expect(ui.totals).toHaveCount(0);
  await expect(ui.approve).toHaveCount(0);
  await expect(ui.amount).toHaveValue('-12,50');
  const state = await (await request.get(fixture + '/__test__/state')).json();
  expect(state.commitCount).toBe(0);
});

test('an explicit save rejection keeps the reviewed movement available for a confirmed retry', async ({ page, request }) => {
  const ui = await openExpense(page);
  const attempts: unknown[] = [];
  await page.route('**/api/v1/import/commit', async (route) => {
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) {
      await route.fulfill({ status: 400, json: { error: { message: 'No se pudo guardar el movimiento de prueba.' } } });
      return;
    }
    await route.continue();
  });

  await ui.amount.fill('-12,50');
  await ui.preview.press('Enter');
  await ui.approve.press('Enter');
  await expect(page.getByRole('alert')).toContainText('No se pudo guardar el movimiento de prueba.');
  await expect(ui.approve).toBeEnabled();
  await expect(page.getByText(/Importe:\s*-12,50\s*€/)).toBeVisible();
  expect(attempts).toHaveLength(1);

  await ui.approve.press('Enter');
  await expect(page.locator('.movement-operation-notice')).toContainText('Movimiento confirmado');
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  const state = await (await request.get(fixture + '/__test__/state')).json();
  expect(state.commitCount).toBe(1);
  expect(state.lastImportCommit).toEqual(state.lastImportPreview);
});

test('an uncertain save does not offer a direct retry', async ({ page }) => {
  const ui = await openExpense(page);
  await page.route('**/api/v1/import/commit', (route) => route.abort());

  await ui.amount.fill('-12,50');
  await ui.preview.press('Enter');
  await ui.approve.press('Enter');
  await expect(page.getByRole('alert')).toContainText('No se pudo confirmar si se guardó el movimiento.');
  await expect(ui.approve).toHaveCount(0);
  await expect(ui.amount).toHaveValue('-12,50');
});
