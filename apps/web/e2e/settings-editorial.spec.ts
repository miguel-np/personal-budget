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
  await page.setViewportSize({ width: 320, height: 900 });
  let writes = 0;
  page.on('request', (entry) => {
    if (entry.method() === 'PUT' && new URL(entry.url()).pathname === '/api/v1/preferences/currency') writes += 1;
  });
  await page.route('**/api/v1/accounts', async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    const account = payload.data.find((entry: { id: string }) => entry.id === 'synthetic-account-1');
    account.nativeCurrencyCode = null;
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/settings');
  const editor = page.locator('.currency-settings');
  await editor.getByText('Tipos de cambio manuales (0)', { exact: true }).click();
  await editor.getByRole('button', { name: 'Añadir tasa' }).click();
  const origin = editor.getByLabel('Origen', { exact: true });
  await expect(origin).toBeFocused();
  await origin.pressSequentially('usd');
  await expect(origin).toBeFocused();
  await expect(origin).toHaveValue('USD');
  const source = editor.getByLabel('Fuente', { exact: true });
  const amount = editor.getByLabel('Tasa', { exact: true });
  const display = editor.getByLabel('Divisa de análisis (código ISO de 3 letras)', { exact: true });
  const disclosure = editor.getByText('Tipos de cambio manuales (1)', { exact: true });
  const save = editor.getByRole('button', { name: 'Guardar preferencias', exact: true });
  await source.fill('');
  await disclosure.press('Enter');
  await expect(origin).toBeHidden();
  const nativeDisclosure = editor.getByText('Divisa nativa por cuenta', { exact: true });
  const nativeCode = editor.getByLabel('Divisa nativa de Cuenta sintética', { exact: true });
  await nativeDisclosure.press('Enter');
  await nativeCode.fill('US');
  await nativeDisclosure.press('Enter');
  await expect(nativeCode).toBeHidden();
  await display.fill('EU');
  await save.press('Enter');
  await expect(display).toBeFocused();
  await expect(display).toHaveAccessibleDescription(/Indica la divisa de análisis/u);
  await expect(origin).toBeHidden();
  expect(writes).toBe(0);
  await display.fill('EUR');
  await expect(display).not.toHaveAttribute('aria-invalid');

  await save.press('Enter');
  await expect(nativeCode).toBeFocused();
  await expect(nativeCode).toHaveAccessibleDescription(/Las divisas por cuenta deben tener tres letras/u);
  await expect(origin).toBeHidden();
  expect(writes).toBe(0);
  await nativeCode.fill('');
  await expect(nativeCode).not.toHaveAttribute('aria-invalid');

  await save.press('Enter');
  await expect(editor.getByRole('alert')).toContainText('Tasa 1: introduce una tasa positiva');
  await expect(amount).toBeFocused();
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(amount).toHaveAccessibleDescription(/Tasa 1: introduce una tasa positiva/u);
  await expect(origin).toHaveValue('USD');
  expect(writes).toBe(0);
  await amount.fill('0,92');
  await expect(amount).not.toHaveAttribute('aria-invalid');

  await disclosure.press('Enter');
  await expect(source).toBeHidden();
  await save.press('Enter');
  await expect(editor.getByRole('alert')).toContainText('Tasa 1: indica cuándo se aplica y la fuente');
  await expect(source).toBeFocused();
  await expect(source).toHaveAttribute('aria-invalid', 'true');
  await expect(amount).toHaveValue('0,92');
  expect(writes).toBe(0);
  await source.fill('manual');
  const saved = page.waitForRequest((request) => request.method() === 'PUT' && request.url().endsWith('/preferences/currency'));
  await editor.getByRole('button', { name: 'Guardar preferencias', exact: true }).click();
  const payload = (await saved).postDataJSON();
  expect(Object.keys(payload).sort()).toEqual(['accountCurrencyOverrides', 'displayCurrency', 'exchangeRates']);
  expect(payload).toMatchObject({
    displayCurrency: 'EUR', accountCurrencyOverrides: {},
    exchangeRates: [{ fromCurrency: 'USD', toCurrency: 'EUR', rate: '0.92', source: 'manual' }],
  });
  await expect(editor.getByRole('status')).toContainText('Preferencias monetarias guardadas localmente.');
  expect(writes).toBe(1);
  await expect(editor.locator('[aria-invalid="true"]')).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'Guardar preferencias', exact: true })).toBeDisabled();
});

test('a remote currency save error preserves the draft and does not redirect focus', async ({ page }) => {
  const { promise: release, resolve } = Promise.withResolvers<void>();
  await page.route('**/api/v1/preferences/currency', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    await release;
    return route.fulfill({ status: 503, json: { error: { message: 'No se pudieron guardar las preferencias monetarias.' } } });
  });
  await page.goto('/settings');
  const editor = page.locator('.currency-settings');
  const display = editor.getByLabel('Divisa de análisis (código ISO de 3 letras)', { exact: true });
  const destination = editor.getByRole('heading', { name: 'Divisa de análisis y conversiones' });
  await display.fill('GBP');
  try {
    await editor.getByRole('button', { name: 'Guardar preferencias', exact: true }).press('Enter');
    await expect(editor.getByRole('button', { name: 'Guardando…', exact: true })).toBeVisible();
    await destination.focus();
    await expect(destination).toBeFocused();
  } finally { resolve(); }
  await expect(editor.getByRole('alert')).toContainText('No se pudieron guardar las preferencias monetarias.');
  await expect(destination).toBeFocused();
  await expect(display).toHaveValue('GBP');
  await expect(display).not.toHaveAttribute('aria-invalid');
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

test('contradictory provider availability is not presented as confirmed readiness', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.includes('/assistant/') && request.method() !== 'GET') calls.push(request.method());
  });
  const providerIds = [['ollama', 'Asistente local'], ['openai', 'OpenAI API'], ['custom-contradiction', 'Compatible incoherente']];
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: {
    enabled: true, providers: providerIds.map(([id, label]) => ({ id, label, status: 'available', configured: false,
      models: [{ id: 'modelo', status: 'available' }],
    })),
  } }));
  await page.goto('/settings');
  const diagnostics = page.getByRole('article', { name: 'Estado de los servicios' });
  for (const [, label] of providerIds) {
    const row = diagnostics.getByRole('listitem').filter({ hasText: label! });
    await expect.soft(row.locator('.settings-service-state')).toHaveText('Sin comprobar');
    await expect.soft(row.getByText('La respuesta de estado es incoherente. Actualiza el diagnóstico.', { exact: true })).toBeVisible();
  }
  expect(calls).toEqual([]);
});

test('a failed budget switch leaves the current budget and the chosen alternative visible', async ({ page }) => {
  await page.route('**/api/v1/budgets', (route) => route.fulfill({ json: { data: [
    { key: 'a'.repeat(64), name: 'Original sintético', active: true },
    { key: 'b'.repeat(64), name: 'Alternativo sintético', active: false },
  ] } }));
  await page.route('**/api/v1/budgets/active', (route) => route.fulfill({
    status: 503, json: { error: { message: 'No se pudo confirmar el cambio de presupuesto.' } },
  }));
  await page.goto('/settings');
  const budget = page.getByRole('article', { name: 'Presupuesto local activo' });
  const switchButton = budget.getByRole('button', { name: 'Cambiar presupuesto activo' });
  await expect(switchButton).toBeDisabled();
  await budget.getByLabel('Presupuesto disponible').selectOption('b'.repeat(64));
  await switchButton.click();
  await expect(budget.getByRole('alert')).toContainText('No se pudo confirmar el cambio de presupuesto.');
  await expect(budget.getByText('Activo:', { exact: false })).toContainText('Original sintético');
  await expect(budget.getByLabel('Presupuesto disponible')).toHaveValue('b'.repeat(64));
});

test('model evidence in Settings distinguishes local detection from past responses', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let localModelStatus = 'available';
  let openAiAllObserved = false;
  const advanced = { streaming: 'unknown', structuredOutput: 'unknown', toolCalling: 'unknown' };
  const declared = { streaming: 'operator-declared', structuredOutput: 'unknown', toolCalling: 'operator-declared' };
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  const capabilitySupport = { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' };
  const configOnly = { id: 'modelo-configurado', status: 'configured', capabilitySupport: { toolCalling: 'supported' } };
  const longName = 'modelo-local-sintetico-'.repeat(4);
  const traffic: { url: string; method: string }[] = [];
  page.on('request', (request) => { if (/^https?:/u.test(request.url())) traffic.push({ url: request.url(), method: request.method() }); });
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: {
    enabled: true, providers: [
      { id: 'ollama', status: localModelStatus, configured: true, models: [{ id: longName, status: localModelStatus, capabilities, capabilitySupport, evidence: { schemaVersion: 1, observation: localModelStatus === 'available' ? 'local-model-detected' : 'none', advanced } }] },
      { id: 'openai', status: openAiAllObserved ? 'available' : 'configured', configured: true,
        models: [{ id: 'modelo-con-texto', status: 'available', capabilities, capabilitySupport, evidence: { schemaVersion: 1, observation: 'accepted-text-response', advanced } }, ...(openAiAllObserved ? [] : [configOnly])] },
      { id: 'custom-demo', label: 'Proveedor compatible de ejemplo', status: 'configured', configured: true,
        models: [{ id: 'respuesta-comprobada', status: 'available', capabilities, capabilitySupport, evidence: { schemaVersion: 1, observation: 'accepted-provider-response', advanced } }, configOnly] },
      { id: 'custom-observed', label: 'Proveedor con respuesta previa', status: 'available', configured: true,
        models: [{ id: 'modelo-observado', status: 'available',
          capabilities: { textGeneration: true, streaming: true, structuredOutput: false, toolCalling: true },
          capabilitySupport: { streaming: 'supported', structuredOutput: 'unverified', toolCalling: 'supported' },
          evidence: { schemaVersion: 1, observation: 'accepted-provider-response', advanced: declared } }] },
      { id: 'custom-malformed', label: 'Proveedor con contrato incompleto', status: 'available',
        models: [{ id: 'sin-configuracion', status: 'available', capabilities, capabilitySupport, evidence: { schemaVersion: 1, observation: 'accepted-provider-response', advanced } }] },
      { id: 'custom-legacy', label: 'Proveedor sin contrato conocido', status: 'available', configured: true,
        models: [{ id: 'contrato-antiguo', status: 'available' }, { id: 'version-futura', status: 'available',
          evidence: { schemaVersion: 2, observation: 'accepted-provider-response', advanced: declared } }] },
    ],
  } }));
  await page.goto('/settings');
  const diagnostics = page.getByRole('article', { name: 'Estado de los servicios' });
  const local = diagnostics.locator('.settings-service-row').filter({ hasText: 'Asistente local' });
  const openai = diagnostics.locator('.settings-service-row').filter({ hasText: 'OpenAI API' });
  const compatible = diagnostics.locator('.settings-service-row').filter({ hasText: 'Proveedor compatible de ejemplo' });
  const observed = diagnostics.locator('.settings-service-row').filter({ hasText: 'Proveedor con respuesta previa' });
  await expect(observed.getByText('Se han recibido respuestas del proveedor en esta instancia. El diagnóstico no envía preguntas.', { exact: true })).toBeVisible();
  await expect(observed.getByText(/respuesta[s]? pública[s]?/iu)).toHaveCount(0);
  await observed.getByText('Estado de los modelos (1)', { exact: true }).press('Enter');
  await expect(observed.getByText(/Funciones declaradas.*streaming.*herramientas/iu)).toBeVisible();
  const malformed = diagnostics.locator('.settings-service-row').filter({ hasText: 'Proveedor con contrato incompleto' });
  await malformed.getByText('Estado de los modelos (1)', { exact: true }).press('Enter');
  await expect(malformed.getByText('Sin verificar', { exact: true })).toBeVisible();
  await expect(malformed.getByText(/Se han recibido respuestas|Se recibió una respuesta|Funciones declaradas/iu)).toHaveCount(0);
  const legacy = diagnostics.locator('.settings-service-row').filter({ hasText: 'Proveedor sin contrato conocido' });
  await legacy.getByText('Estado de los modelos (2)', { exact: true }).press('Enter');
  await expect(legacy.getByText('Sin verificar', { exact: true })).toHaveCount(2);
  await expect(legacy.getByText(/Se han recibido respuestas|Se recibió una respuesta|Funciones declaradas/iu)).toHaveCount(0);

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
  await expect(compatible.getByText('Se recibió una respuesta del proveedor en esta instancia')).toBeVisible();
  await expect(compatible.getByText('Configurado, sin verificar', { exact: true })).toBeVisible();
  await expect(compatible.getByText(/herramientas|texto verificado/u)).toHaveCount(0);

  for (const width of [320, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const declaration = observed.getByText(/Funciones declaradas.*streaming.*herramientas/iu);
  const observedName = observed.getByText('modelo-observado', { exact: true });
  const observedEvidence = observed.getByText('Se recibió una respuesta del proveedor en esta instancia', { exact: true });
  const declarationBox = await declaration.boundingBox();
  const nameBox = await observedName.boundingBox();
  const evidenceBox = await observedEvidence.boundingBox();
  expect(declarationBox).not.toBeNull();
  expect(nameBox).not.toBeNull();
  expect(evidenceBox).not.toBeNull();
  expect(declarationBox!.x).toBeLessThanOrEqual(nameBox!.x + 1);
  expect(declarationBox!.x + declarationBox!.width).toBeGreaterThanOrEqual(evidenceBox!.x + evidenceBox!.width - 1);
  await page.setViewportSize({ width: 320, height: 800 });
  localModelStatus = 'model_missing';
  openAiAllObserved = true;
  await diagnostics.getByRole('button', { name: 'Actualizar diagnóstico' }).press('Enter');
  await expect(local.getByText('No detectado por Ollama', { exact: true })).toBeVisible();
  await expect(openai.getByText(/^Se han recibido respuestas del proveedor en esta instancia\. El diagnóstico no envía preguntas\. Límite local:/u)).toBeVisible();
  await expect(openai.getByText(/respuesta[s]? pública[s]?/iu)).toHaveCount(0);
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

test('budget list recovery distinguishes unknown from empty and retains focus and choice', async ({ page }) => {
  let requests = 0;
  let bootstrapping = true;
  const localBudgets = [
    { key: 'a'.repeat(64), name: 'Presupuesto habitual', active: true },
    { key: 'b'.repeat(64), name: 'Otro presupuesto', active: false },
  ];
  let writes = 0;
  let release = () => {};
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/api\/v1\/budgets(?:\/active)?$/u, async route => {
    if (route.request().method() === 'POST') { writes++; return route.fulfill({ status: 500, json: {} }); }
    if (bootstrapping) {
      bootstrapping = false;
      return route.fulfill({ json: { data: localBudgets } });
    }
    if (++requests === 2) await delayed;
    if (requests === 1 || requests === 3) return route.fulfill({ status: 503, json: { error: { message: 'No se pudo consultar la lista' } } });
    if (requests === 4) return route.fulfill({ contentType: 'application/json', body: 'null' });
    if (requests === 5) return route.fulfill({ json: { data: [{ ...localBudgets[0], key: 'not-an-opaque-key' }] } });
    const data = requests === 6 ? [] : localBudgets;
    return route.fulfill({ json: { data } });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/settings');
  const panel = page.getByRole('article', { name: 'Presupuesto local activo' });
  const refresh = panel.getByRole('button', { name: 'Actualizar lista' });
  const change = panel.getByRole('button', { name: 'Cambiar presupuesto activo' });
  await expect(panel.getByRole('alert')).toHaveText('No se pudo consultar la lista');
  await expect(panel.getByText('Ninguno seleccionado')).toHaveCount(0);
  await expect(change).toBeDisabled();
  await refresh.press('Enter');
  await expect(refresh).toBeFocused();
  await expect(refresh).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  expect(requests).toBe(2);
  release();
  await expect(panel.getByText('Presupuesto habitual', { exact: true })).toBeVisible();
  const select = panel.getByLabel('Presupuesto disponible');
  await select.selectOption('b'.repeat(64));
  await expect(change).toBeEnabled();
  await refresh.press('Enter');
  await expect(panel.getByText('Activo en la última consulta:', { exact: false })).toBeVisible();
  await expect(select).toHaveValue('b'.repeat(64));
  await expect(change).toBeDisabled();
  await expect(select).toBeDisabled();
  await expect(refresh).toBeFocused();
  await refresh.press('Enter');
  await expect(panel.getByRole('alert')).toHaveText('No se pudo verificar la lista de presupuestos locales.');
  await expect(panel.getByText('Ninguno seleccionado')).toHaveCount(0);
  await expect(select).toHaveValue('b'.repeat(64));
  await refresh.press('Enter');
  await expect.poll(() => requests).toBe(5);
  await expect(panel.getByRole('alert')).toHaveText('No se pudo verificar la lista de presupuestos locales.');
  await expect(change).toBeDisabled();
  await expect(select).toHaveValue('b'.repeat(64));
  await refresh.press('Enter');
  await expect(panel.getByText('Ninguno seleccionado')).toBeVisible();
  await expect(panel.getByText(/No hay presupuestos locales disponibles/u)).toBeVisible();
  await expect(change).toBeDisabled();
  expect(writes).toBe(0);
});

for (const [width, theme] of [[320, 'dark'], [1280, 'light']] as const) {
  test(`Settings distinguishes observed capabilities from declaration, expiry and refresh at ${width}px ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const now = new Date();
    await page.clock.install({ time: now });
    const verifiedAt = now.getTime() - 3_540_000;
    const observation = { capability: 'streaming', verifiedAt, expiresAt: verifiedAt + 3_600_000 };
    const capabilities = { textGeneration: true, streaming: true, structuredOutput: false, toolCalling: true };
    const capabilitySupport = { streaming: 'supported', structuredOutput: 'unverified', toolCalling: 'supported' };
    const evidence = { schemaVersion: 1, observation: 'none', advanced: { streaming: 'operator-declared', structuredOutput: 'unknown', toolCalling: 'operator-declared' } };
    let reads = 0;
    let releaseRefresh = () => {};
    const heldRefresh = new Promise<void>(resolve => { releaseRefresh = resolve; });
    const outbound: string[] = [];
    page.on('request', request => {
      if (/^https?:/u.test(request.url()) && (new URL(request.url()).hostname !== '127.0.0.1' || (request.url().includes('/api/v1/assistant/') && request.method() !== 'GET'))) outbound.push(request.url());
    });
    await page.route('**/api/v1/assistant/status', async route => {
      reads++;
      if (reads === 2) await heldRefresh;
      const model = (id: string, observations: unknown[]) => ({ id, status: 'configured', capabilities, capabilitySupport, evidence, observations });
      const renewed = { ...observation, verifiedAt: now.getTime() + 60_000, expiresAt: now.getTime() + 3_660_000 };
      return route.fulfill({ json: { providers: [
        { id: 'custom-demo', label: 'Proveedor sintético', status: 'configured', configured: true,
          models: [model('a', reads === 1 ? [observation] : reads === 2 ? [renewed] : []), model('b', [])] },
        { id: 'custom-other', label: 'Otra conexión sintética', status: 'configured', configured: true, models: [model('a', [])] },
      ] } });
    });
    await page.goto('/settings');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const diagnostics = page.getByRole('article', { name: 'Estado de los servicios' });
    const connection = diagnostics.locator('.settings-service-row').filter({ hasText: 'Proveedor sintético' });
    const disclosure = connection.getByText('Estado de los modelos (2)', { exact: true });
    await disclosure.press('Enter');
    const rowA = connection.locator('dl > div').filter({ has: page.getByText('a', { exact: true }) });
    const rowB = connection.locator('dl > div').filter({ has: page.getByText('b', { exact: true }) });
    const observed = 'Funciones observadas en una respuesta válida durante la última hora: streaming.';
    const declaredOnly = 'Funciones declaradas (sin comprobación vigente): herramientas.';
    const bothDeclared = 'Funciones declaradas (sin comprobación vigente): streaming, herramientas.';
    await expect(rowA.getByText(observed)).toBeVisible();
    await expect(rowA.getByText(declaredOnly)).toBeVisible();
    await expect(rowB.getByText(bothDeclared)).toBeVisible();
    const other = diagnostics.locator('.settings-service-row').filter({ hasText: 'Otra conexión sintética' });
    await other.getByText('Estado de los modelos (1)', { exact: true }).press('Enter');
    await expect(other.getByText(bothDeclared)).toBeVisible();
    await disclosure.focus();
    await page.clock.fastForward(60_000);
    await expect(rowA.getByText(bothDeclared)).toBeVisible();
    await expect(rowA.getByText(observed)).toHaveCount(0);
    await expect(disclosure).toBeFocused();
    expect(reads).toBe(1);
    const refresh = diagnostics.getByRole('button', { name: 'Actualizar diagnóstico' });
    await refresh.press('Enter');
    await expect.poll(() => reads).toBe(2);
    await expect(rowA.getByText(observed)).toHaveCount(0);
    releaseRefresh();
    await expect(rowA.getByText(observed)).toBeVisible();
    await expect(refresh).toBeFocused();
    await refresh.press('Enter');
    await expect.poll(() => reads).toBe(3);
    await expect(rowA.getByText(bothDeclared)).toBeVisible();
    await expect(rowA.getByText(observed)).toHaveCount(0);
    await expect(refresh).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(outbound).toEqual([]);
  });
}
