import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('keyboard navigation reaches settings groups and unsaved theme changes stay in the form', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('/settings');
  const nav = page.getByRole('navigation', { name: 'Secciones de configuración' });
  await nav.getByRole('link', { name: 'Interfaz' }).focus();
  await nav.getByRole('link', { name: 'Interfaz' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Apariencia y formato regional' })).toBeFocused();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().endsWith('/preferences/app')) writes.push(request.url());
  });
  const theme = page.getByRole('combobox', { name: 'Tema', exact: true });
  await theme.selectOption('light');
  await expect(page.getByRole('button', { name: 'Guardar preferencias de interfaz' })).toBeEnabled();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Descartar cambios de interfaz' }).click();
  await expect(theme).toHaveValue('system');
  await expect(theme).toBeFocused();
  await expect(page.getByRole('button', { name: 'Guardar preferencias de interfaz' })).toBeDisabled();
  expect(writes).toEqual([]);
  await nav.getByRole('link', { name: 'Copias y recuperación' }).click();
  await expect(page.getByRole('heading', { name: 'Copias de seguridad y restauración' })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a rate keeps its focus while editing and a comma decimal is normalized on save', async ({ page }) => {
  await page.goto('/settings');
  const editor = page.locator('.currency-settings');
  await editor.getByText('Tipos de cambio manuales (0)', { exact: true }).click();
  await editor.getByRole('button', { name: 'Añadir tasa' }).click();
  const origin = editor.getByLabel('Origen', { exact: true });
  await expect(origin).toBeFocused();
  await origin.pressSequentially('usd');
  await expect(origin).toBeFocused();
  await expect(origin).toHaveValue('USD');
  await editor.getByRole('button', { name: 'Guardar preferencias', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('Tasa 1: introduce una tasa positiva');
  await editor.getByLabel('Tasa', { exact: true }).fill('0,92');
  const saved = page.waitForRequest((request) => request.method() === 'PUT' && request.url().endsWith('/preferences/currency'));
  await editor.getByRole('button', { name: 'Guardar preferencias', exact: true }).click();
  expect((await saved).postDataJSON()).toMatchObject({
    displayCurrency: 'EUR',
    exchangeRates: [{ fromCurrency: 'USD', toCurrency: 'EUR', rate: '0.92', source: 'manual' }],
  });
  await expect(editor.getByRole('status')).toContainText('Preferencias monetarias guardadas localmente.');
  await expect(editor.getByRole('button', { name: 'Guardar preferencias', exact: true })).toBeDisabled();
});

test('diagnostics distinguish configuration from availability without a provider request', async ({ page }) => {
  const outbound: string[] = [];
  page.on('request', (request) => { if (request.method() === 'POST' && request.url().includes('/assistant/')) outbound.push(request.url()); });
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: {
    enabled: false, providers: [{ id: 'ollama', status: 'disabled' }, { id: 'openai', status: 'configured' }],
  } }));
  await page.route('**/api/v1/assistant/web-search/status', (route) => route.fulfill({ json: { enabled: true } }));
  await page.goto('/settings');
  const diagnostics = page.getByRole('article', { name: 'Estado de los servicios' });
  await expect(diagnostics.getByRole('listitem').filter({ hasText: 'Asistente local' })).toContainText('Desactivado');
  await expect(diagnostics.getByRole('listitem').filter({ hasText: 'OpenAI API' }).locator('.settings-service-state')).toHaveText('Configurado');
  await expect(diagnostics.getByRole('listitem').filter({ hasText: 'Búsqueda de fuentes públicas' })).toContainText('Configurado');
  await diagnostics.getByRole('button', { name: 'Actualizar diagnóstico' }).click();
  await expect(diagnostics.getByText(/Diagnóstico actualizado/)).toBeVisible();
  expect(outbound).toEqual([]);
});

test('a failed budget switch leaves the current budget and the chosen alternative visible', async ({ page }) => {
  await page.route('**/api/v1/budgets', (route) => route.fulfill({ json: { data: [
    { key: 'first', name: 'Original sintético', active: true },
    { key: 'second', name: 'Alternativo sintético', active: false },
  ] } }));
  await page.route('**/api/v1/budgets/active', (route) => route.fulfill({
    status: 503, json: { error: { message: 'Actual no confirmó el cambio.' } },
  }));
  await page.goto('/settings');
  const budget = page.getByRole('article', { name: 'Presupuesto local activo' });
  const switchButton = budget.getByRole('button', { name: 'Cambiar presupuesto activo' });
  await expect(switchButton).toBeDisabled();
  await budget.getByLabel('Presupuesto disponible').selectOption('second');
  await switchButton.click();
  await expect(budget.getByRole('alert')).toContainText('Actual no confirmó el cambio.');
  await expect(budget.getByText('Activo:', { exact: false })).toContainText('Original sintético');
  await expect(budget.getByLabel('Presupuesto disponible')).toHaveValue('second');
});
