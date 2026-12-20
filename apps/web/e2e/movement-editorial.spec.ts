import { expect, test } from '@playwright/test';

test('movement actions and ledger remain usable by keyboard on a narrow screen', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/movements');
  const registrar = page.getByRole('button', { name: 'Añadir un movimiento' });
  await registrar.focus();
  await page.keyboard.press('Enter');
  const close = page.getByRole('button', { name: 'Cerrar formulario' });
  await expect(close).toHaveAttribute('aria-expanded', 'true');
  await close.focus();
  await page.keyboard.press('Enter');
  await expect(registrar).toHaveAttribute('aria-expanded', 'false');
  const ledger = page.getByRole('region', { name: /Movimientos paginados/ });
  await ledger.focus();
  await expect(ledger).toBeFocused();
  await expect(ledger.getByRole('table', { name: 'Movimientos de la página actual' })).toBeVisible();
  await page.getByText('Más filtros', { exact: true }).press('Enter');
  const scopeLink = page.getByRole('link', { name: 'Elegir qué cuentas se analizan' });
  await scopeLink.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('history keeps export visible and exposes group changes only after selecting an expense', async ({ page, request }) => {
  const fixture = 'http://127.0.0.1:3000';
  const reset = await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.goto('/movements');
  const help = page.getByText('Cambiar de categoría varios gastos', { exact: true });
  const expense = page.getByRole('checkbox', { name: 'Seleccionar Supermercado sintético' });
  const exportButton = page.getByRole('button', { name: 'Preparar exportación' });
  const category = page.getByLabel('Nueva categoría');
  const review = page.getByRole('button', { name: 'Revisar cambio' });
  const confirm = page.getByRole('button', { name: 'Confirmar cambio' });
  await expect(exportButton).toBeVisible();
  await expect(category).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await expect(confirm).toHaveCount(0);
  await help.press('Enter');
  await expect(help).toBeFocused();
  await expect(page.getByText(/Marca los gastos de esta página/)).toBeVisible();
  await expect(category).toHaveCount(0);

  await expense.focus();
  await expense.evaluate((element) => {
    window.scrollBy(0, element.getBoundingClientRect().bottom - window.innerHeight + 20);
  });
  const isCheckboxOnScreen = () => expense.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight;
  });
  await expect.poll(isCheckboxOnScreen).toBe(true);
  await page.keyboard.press('Space');
  await expect(expense).toBeChecked();
  await expect.poll(isCheckboxOnScreen).toBe(true);
  await expect(expense).toBeFocused();
  const liveCount = page.locator('.movement-selection-count[aria-live="polite"][aria-atomic="true"]');
  await expect(liveCount).toBeVisible();
  await expect(liveCount).toHaveText('1 gasto seleccionado de esta página');
  await expect(confirm).toBeDisabled();
  await category.selectOption('synthetic-restaurants');
  await review.press('Enter');
  await expect(confirm).toBeEnabled();
  expect((await (await request.get(fixture + '/__test__/state')).json()).categoryWrites).toBe(0);
  await help.press('Enter');
  await expect(confirm).toBeEnabled();

  await expense.press('Space');
  await expect(expense).not.toBeChecked();
  await expect(expense).toBeFocused();
  await expect(category).toHaveCount(0);
  await expense.press('Space');
  await expect(confirm).toBeDisabled();
  await expect(exportButton).toBeVisible();
  expect((await (await request.get(fixture + '/__test__/state')).json()).categoryWrites).toBe(0);
});

for (const moveFocus of [false, true]) {
  test('saving selected expenses ' + (moveFocus ? 'does not move focus from search' : 'returns focus to history'), async ({ page, request }) => {
    const fixture = 'http://127.0.0.1:3000';
    const reset = await request.post(fixture + '/__test__/reset');
    await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
    await page.setViewportSize({ width: 320, height: 667 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route('**/api/v1/insights/categorize', async (route) => {
      if (route.request().postDataJSON().commit) {
        waiting.resolve();
        await release.promise;
      }
      await route.continue();
    });

    try {
      await page.goto('/movements');
      await page.getByRole('checkbox', { name: 'Seleccionar Supermercado sintético' }).check();
      await page.getByLabel('Nueva categoría').selectOption('synthetic-restaurants');
      await page.getByRole('button', { name: 'Revisar cambio' }).click();
      await page.getByRole('button', { name: 'Confirmar cambio' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Cambiar categoría' }).click();
      await waiting.promise;
      const submitting = page.getByRole('button', { name: 'Procesando…' });
      await expect(submitting).toBeFocused();
      await expect(submitting).toHaveAttribute('aria-disabled', 'true');
      const search = page.getByRole('searchbox', { name: 'Buscar' });
      if (moveFocus) await search.focus();
      release.resolve();
      await expect(page.locator('.movement-operation-notice')).toContainText('Se ha confirmado la categoría de 1 movimiento');
      await expect(moveFocus ? search : page.getByRole('heading', { name: 'Transacciones' })).toBeFocused();
      expect((await (await request.get(fixture + '/__test__/state')).json()).categoryWrites).toBe(1);
    } finally {
      release.resolve();
    }
  });
}

for (const [width, height, colorScheme] of [[320, 667, 'dark'], [390, 844, 'light'], [1340, 900, 'dark']] as const) {
  test('recording actions are distinct, fully visible and in reading order at ' + width + 'px', async ({ page, request }) => {
    await request.post('http://127.0.0.1:3000/__test__/reset');
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/movements');
    const actions = page.locator('.movement-tools-header');
    const manual = actions.getByRole('button', { name: 'Añadir un movimiento' });
    const transfer = actions.getByRole('button', { name: 'Registrar un traspaso' });
    const statement = actions.getByRole('button', { name: 'Importar un extracto' });
    await manual.focus();
    await expect(manual).toBeFocused();
    for (const button of [manual, transfer, statement]) {
      await expect(button).toBeFocused();
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      await expect(button).toHaveCSS('outline-width', '3px');
      const area = (await button.boundingBox())!;
      expect(area.height).toBeGreaterThanOrEqual(44);
      expect(area.width).toBeGreaterThanOrEqual(44);
      expect(area.x).toBeGreaterThanOrEqual(0);
      expect(area.x + area.width).toBeLessThanOrEqual(width);
      if (button !== statement) await page.keyboard.press('Tab');
    }
    const [mainArea, transferArea, statementArea] = await Promise.all([manual.boundingBox(), transfer.boundingBox(), statement.boundingBox()]);
    if (width <= 600) {
      expect(mainArea!.width).toBeGreaterThan(transferArea!.width);
      expect(mainArea!.y + mainArea!.height).toBeLessThan(transferArea!.y);
      expect(transferArea!.y).toBe(statementArea!.y);
      expect(transferArea!.x + transferArea!.width).toBeLessThan(statementArea!.x);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('existing record and import drafts stay independent; writes still require confirmation', async ({ page, request }) => {
  const fixture = 'http://127.0.0.1:3000';
  await request.post(fixture + '/__test__/reset');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/movements');
  const manual = page.getByRole('button', { name: 'Añadir un movimiento' });
  const transfer = page.getByRole('button', { name: 'Registrar un traspaso' });
  await manual.press('Enter');
  const concept = page.getByLabel('Concepto', { exact: true });
  await concept.fill('Apuntado pero no guardado');
  await page.getByRole('button', { name: 'Importar un extracto' }).press('Enter');
  await expect(concept).toHaveValue('Apuntado pero no guardado');

  await page.getByLabel('Archivo CSV u OFX').setInputFiles({
    name: 'extracto-sintetico.csv', mimeType: 'text/csv',
    buffer: Buffer.from('date;description;amount\n2026-10-12;Extracto sintético;12,50\n'),
  });
  const importPanel = page.locator('.import-panel');
  await importPanel.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await importPanel.getByLabel('Formato de fecha').selectOption('iso');
  await importPanel.getByLabel('Separador decimal').selectOption(',');
  await importPanel.getByRole('button', { name: 'Validar y previsualizar' }).press('Enter');
  const confirmImport = importPanel.getByRole('button', { name: 'Confirmar importación (1)' });
  await expect(confirmImport).toBeVisible();

  await transfer.press('Enter');
  await expect(page.getByRole('heading', { name: 'Traspaso entre cuentas' })).toBeVisible();
  await expect(page.getByText('no mueve dinero en tu banco.', { exact: false })).toBeVisible();
  await expect(concept).toHaveCount(0);
  await expect(confirmImport).toBeVisible();
  await manual.press('Enter');
  await expect(page.getByRole('heading', { name: 'Traspaso entre cuentas' })).toHaveCount(0);
  await expect(concept).toHaveValue('Apuntado pero no guardado');
  await expect(confirmImport).toBeVisible();

  const state = await (await request.get(fixture + '/__test__/state')).json();
  expect(state.commitCount).toBe(0);
  expect(state.transferCommitCount).toBe(0);
});
