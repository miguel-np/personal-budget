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

test('model evidence in Settings distinguishes local detection from past responses', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let localModelStatus = 'available';
  const configOnly = { id: 'modelo-configurado', status: 'configured', capabilitySupport: { toolCalling: 'supported' } };
  const longName = 'modelo-local-sintetico-'.repeat(4);
  const traffic: { url: string; method: string }[] = [];
  page.on('request', (request) => { if (/^https?:/u.test(request.url())) traffic.push({ url: request.url(), method: request.method() }); });
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: {
    enabled: true, providers: [
      { id: 'ollama', status: localModelStatus, configured: true, models: [{ id: longName, status: localModelStatus }] },
      { id: 'openai', status: 'configured', configured: true, models: [{ id: 'modelo-con-texto', status: 'available' }, configOnly] },
      { id: 'custom-demo', label: 'Proveedor compatible de ejemplo', status: 'configured', configured: true,
        models: [{ id: 'respuesta-comprobada', status: 'available' }, configOnly] },
    ],
  } }));
  await page.goto('/settings');
  const diagnostics = page.getByRole('article', { name: 'Estado de los servicios' });
  const local = diagnostics.locator('.settings-service-row').filter({ hasText: 'Asistente local' });
  const openai = diagnostics.locator('.settings-service-row').filter({ hasText: 'OpenAI API' });
  const compatible = diagnostics.locator('.settings-service-row').filter({ hasText: 'Proveedor compatible de ejemplo' });

  const localDisclosure = local.getByText('Estado de los modelos (1)', { exact: true });
  await localDisclosure.press('Enter');
  await expect(localDisclosure).toBeFocused();
  await expect(local.getByText(longName)).toBeVisible();
  await expect(local.getByText('Detectado por Ollama', { exact: true })).toBeVisible();
  await expect(local.getByText(/no genera una respuesta/u)).toBeVisible();
  await expect(local.getByText(/Respondió/u)).toHaveCount(0);

  await openai.getByText('Estado de los modelos (2)', { exact: true }).press('Enter');
  await expect(openai.getByText('Respondió con texto en esta instancia')).toBeVisible();
  await expect(openai.getByText('Configurado, sin verificar', { exact: true })).toBeVisible();
  await compatible.getByText('Estado de los modelos (2)', { exact: true }).press('Enter');
  await expect(compatible.getByText('Respondió a una solicitud pública en esta instancia')).toBeVisible();
  await expect(compatible.getByText('Configurado, sin verificar', { exact: true })).toBeVisible();
  await expect(compatible.getByText(/herramientas|texto verificado/u)).toHaveCount(0);

  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  localModelStatus = 'model_missing';
  await diagnostics.getByRole('button', { name: 'Actualizar diagnóstico' }).press('Enter');
  await expect(local.getByText('No detectado por Ollama', { exact: true })).toBeVisible();
  await expect(local.getByText('Detectado por Ollama', { exact: true })).toHaveCount(0);
  expect(traffic.filter(({ url, method }) => new URL(url).hostname !== '127.0.0.1' ||
    (new URL(url).pathname.includes('/assistant/') && method !== 'GET'))).toEqual([]);
});

test('keyboard refresh retains focus and distinguishes unknown status from a failed provider', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/v1/assistant/web-search/status', route => route.fulfill({ json: { enabled: false } }));
  let calls = 0;
  let finishRefresh = () => {};
  const waitForRefresh = new Promise<void>((resolve) => { finishRefresh = resolve; });
  const healthy = { enabled: true, providers: [
    { id: 'ollama', status: 'available', models: [{ id: 'modelo-local', status: 'available' }] },
    { id: 'openai', status: 'configured', models: [{ id: 'modelo-remoto', status: 'configured' }] },
  ] };
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/assistant/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.route('**/api/v1/assistant/status', async (route) => {
    calls += 1;
    if (calls === 2) {
      await waitForRefresh;
      return route.fulfill({ status: 503, json: { error: { message: 'No disponible' } } });
    }
    return route.fulfill({ json: healthy });
  });
  await page.goto('/settings');
  const services = page.getByRole('article', { name: 'Estado de los servicios' });
  const refresh = services.getByRole('button', { name: 'Actualizar diagnóstico' });
  const local = services.locator('.settings-service-row').filter({ hasText: 'Asistente local' });
  try {
    await expect(local.getByText('Disponible', { exact: true })).toBeVisible();
    await refresh.press('Enter');
    await expect(services.getByText(/se muestran los estados anteriores/u)).toBeVisible();
    await expect(refresh).toBeFocused();
    await expect(refresh).toHaveAttribute('aria-disabled', 'true');
    await refresh.press('Enter');
    expect(calls).toBe(2);
  } finally { finishRefresh(); }
  await expect(services.getByText('Sin comprobar', { exact: true })).toHaveCount(2);
  await expect(services.getByText(/Esto no confirma un fallo de la conexión externa/u)).toBeVisible();
  await expect(services.getByText(/No se pudo comprobar el estado de todos los servicios/u)).toBeVisible();
  await expect(refresh).toBeFocused();
  await refresh.press('Enter');
  await expect(local.getByText('Disponible', { exact: true })).toBeVisible();
  await expect(services.getByText('Sin comprobar', { exact: true })).toHaveCount(0);
  expect(calls).toBe(3);
  expect(writes).toEqual([]);
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

test('search status failure remains unverified until a successful local refresh', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  let checks = 0;
  const nonLocal: string[] = [];
  await page.route('**/*', route => {
    const target = new URL(route.request().url());
    if (target.hostname !== '127.0.0.1' || (target.pathname.includes('/assistant/') && route.request().method() !== 'GET')) {
      nonLocal.push(target.pathname);
      return route.abort();
    }
    return route.fallback();
  });
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { enabled: false, providers: [
    { id: 'ollama', status: 'disabled' }, { id: 'openai', status: 'not_configured' },
  ] } }));
  await page.route('**/api/v1/assistant/web-search/status', route => {
    checks += 1;
    if (checks === 1) return route.fulfill({ status: 503, json: {} });
    if (checks === 2) return route.fulfill({ json: {} });
    if (checks === 3) return route.fulfill({ body: 'JSON inválido', contentType: 'application/json' });
    return route.fulfill({ json: { enabled: false } });
  });
  await page.goto('/settings');
  const services = page.getByRole('article', { name: 'Estado de los servicios' });
  const search = services.getByRole('listitem').filter({ hasText: 'Búsqueda de fuentes públicas' });
  const retry = services.getByRole('button', { name: 'Actualizar diagnóstico' });
  await expect(search.locator('.settings-service-state')).toHaveText('Sin comprobar');
  await expect(services.getByText(/No se pudo comprobar el estado de todos los servicios/u)).toBeVisible();
  await expect(services.getByText(/Diagnóstico actualizado/u)).toHaveCount(0);
  expect(checks).toBe(1);
  for (const expected of [2, 3]) {
    const response = page.waitForResponse(item => item.url().endsWith('/api/v1/assistant/web-search/status'));
    await retry.press('Enter');
    await response;
    await expect(retry).toHaveAttribute('aria-disabled', 'false');
    await expect(search.locator('.settings-service-state')).toHaveText('Sin comprobar');
    await expect(services.getByText(/No se pudo comprobar el estado de todos los servicios/u)).toBeVisible();
    await expect(services.getByText(/Diagnóstico actualizado/u)).toHaveCount(0);
    expect(checks).toBe(expected);
  }
  await retry.press('Enter');
  await expect(search.locator('.settings-service-state')).toHaveText('Desactivado');
  await expect(services.getByText(/Diagnóstico actualizado/u)).toBeVisible();
  await expect(retry).toBeFocused();
  expect(checks).toBe(4);
  expect(nonLocal).toEqual([]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
