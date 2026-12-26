import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
});

test('provider selection exposes model capabilities and requires cloud confirmation', async ({ page }) => {
  await page.route('**/api/v1/assistant/status', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      enabled: false, status: 'disabled', defaultProvider: null, selectionRequired: true,
      providers: [
        { id: 'ollama', label: 'Ollama local', status: 'disabled', configured: false, models: [], capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false } },
        { id: 'openai', label: 'OpenAI API', status: 'not_configured', configured: false, models: [{ id: 'synthetic-openai-model', status: 'configured', capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false }, capabilitySupport: { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' } }], capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false } },
      ],
    }),
  }));
  await page.goto('/assistant');
  await expect(page.getByLabel('Proveedor de IA')).toHaveValue('');
  await expect(page.locator('select').first().locator('option[value="openai"]')).toHaveText('OpenAI API · Sin configurar');
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await expect(page.getByLabel('Modelo')).toHaveValue('');
  await page.getByLabel('Modelo').selectOption('synthetic-openai-model');
  const capabilities = page.getByText('Capacidades del modelo', { exact: true });
  await capabilities.focus();
  await capabilities.press('Enter');
  await expect(page.getByText('La integración admite texto. El proveedor no está configurado o está desactivado.', { exact: true })).toBeVisible();
  await expect(page.getByText(/Streaming no disponible en el adaptador/)).toBeVisible();
  await expect(page.getByLabel(/Confirmo que este texto es público o sintético/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enviar consulta a OpenAI' })).toBeDisabled();
});

test('a disabled Ollama provider explains configuration instead of a connection outage', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  let submissions = 0;
  await page.route('**/api/v1/assistant/chat', async (route) => { submissions++; await route.abort(); });
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { providers: [
    { id: 'ollama', label: 'Ollama local', status: 'disabled', configured: false, models: [], capabilities },
  ] } }));
  await page.goto('/assistant');
  const composer = page.locator('.assistant-composer');
  await composer.getByLabel('Proveedor de IA').selectOption('ollama');
  await expect(composer.getByText('Ollama está desactivado en la configuración.', { exact: false })).toBeVisible();
  await expect(composer.getByText(/^Ollama no está disponible/u)).toHaveCount(0);
  await expect(composer.getByLabel('Modelo')).toBeDisabled();
  await expect(composer.getByRole('button', { name: 'Consultar en local' })).toBeDisabled();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(submissions).toBe(0);
});

test('text capabilities distinguish configuration, successful generation and local detection', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  const capabilitySupport = { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' };
  const advanced = { streaming: 'unknown', structuredOutput: 'unknown', toolCalling: 'unknown' };
  let remoteCalls = 0;
  await page.route('**/api/v1/assistant/chat', async (route) => {
    remoteCalls += 1;
    await route.abort();
  });
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: { providers: [
    { id: 'openai', label: 'OpenAI API', status: 'configured', configured: true, capabilities, models: [
      { id: 'synthetic-pending', status: 'configured', capabilities, capabilitySupport },
      { id: 'synthetic-verified', status: 'available', capabilities, capabilitySupport,
        evidence: { schemaVersion: 1, observation: 'accepted-text-response', advanced } },
    ] },
    { id: 'ollama', label: 'Ollama local', status: 'available', configured: true, capabilities, models: [
      { id: 'synthetic-local', status: 'available', capabilities, capabilitySupport,
        evidence: { schemaVersion: 1, observation: 'local-model-detected', advanced } },
      { id: 'synthetic-local-legacy', status: 'available', capabilities, capabilitySupport },
    ] },
  ] } }));
  await page.goto('/assistant');
  const provider = page.getByLabel('Proveedor de IA');
  await provider.selectOption('openai');
  const model = page.getByLabel('Modelo');
  const modelHint = page.getByText('Selecciona un modelo para continuar.', { exact: true });
  await expect(model).toHaveValue('');
  await expect(modelHint).toBeVisible();
  await expect(page.getByText(/^El proveedor no está disponible/u)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Enviar consulta a OpenAI', exact: true })).toBeDisabled();
  await provider.focus();
  await page.keyboard.press('Tab');
  await expect(model).toBeFocused();
  await model.selectOption('synthetic-pending');
  await expect(modelHint).toHaveCount(0);
  const details = page.locator('.assistant-model-details');
  await details.getByText('Capacidades del modelo', { exact: true }).press('Enter');
  await expect(details.getByText(/La generación se comprueba al consultar/)).toBeVisible();
  await model.selectOption('synthetic-verified');
  await expect(details.getByText(/Se recibió una respuesta con texto para el modelo solicitado en esta instancia/)).toBeVisible();
  await provider.selectOption('ollama');
  await expect(model).toHaveValue('');
  await expect(modelHint).toBeVisible();
  await expect(page.getByText(/^Ollama no está disponible/u)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Consultar en local', exact: true })).toBeDisabled();
  await provider.focus();
  await page.keyboard.press('Tab');
  await expect(model).toBeFocused();
  await model.selectOption('synthetic-local');
  await expect(modelHint).toHaveCount(0);
  await details.getByText('Capacidades del modelo', { exact: true }).press('Enter');
  await expect(details.getByText(/detectarlo no verifica que pueda responder/)).toBeVisible();
  await expect(page.getByText('Ollama detecta el modelo seleccionado.', { exact: true })).toBeVisible();
  await model.selectOption('synthetic-local-legacy');
  await expect(page.getByText('Ollama indica disponibilidad; no hay evidencia de detección comprobable.', { exact: true })).toBeVisible();
  await expect(details.getByText(/Se recibió una respuesta con texto para el modelo solicitado en esta instancia/)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(remoteCalls).toBe(0);
});

test('compatible model capabilities distinguish operator declarations from responses', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const capabilities = { textGeneration: true, streaming: true, structuredOutput: false, toolCalling: true };
  const capabilitySupport = { streaming: 'supported', structuredOutput: 'unverified', toolCalling: 'supported' };
  const declaredAdvanced = { streaming: 'operator-declared', structuredOutput: 'unknown', toolCalling: 'operator-declared' };
  const submissions: string[] = [];
  await page.route('**/api/v1/assistant/**', async route => {
    if (route.request().method() === 'POST') {
      submissions.push(route.request().url());
      await route.abort();
    } else await route.fallback();
  });
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { providers: [{
    id: 'custom-demo', label: 'Demo (demo.example)', status: 'configured', configured: true, capabilities,
    models: [
      { id: 'declared', status: 'configured', capabilities, capabilitySupport,
        evidence: { schemaVersion: 1, observation: 'none', advanced: declaredAdvanced } },
      { id: 'responded', status: 'available', capabilities, capabilitySupport,
        evidence: { schemaVersion: 1, observation: 'accepted-provider-response', advanced: declaredAdvanced } },
      { id: 'legacy', status: 'available', capabilities, capabilitySupport },
      { id: 'future', status: 'available', capabilities, capabilitySupport,
        evidence: { schemaVersion: 2, observation: 'accepted-provider-response', advanced: declaredAdvanced } },
      { id: 'malformed', status: 'available', capabilities, capabilitySupport: null,
        evidence: { schemaVersion: 1, observation: 'accepted-provider-response', advanced: declaredAdvanced } },
    ],
  }] } }));
  await page.goto('/assistant');
  const composer = page.locator('.assistant-composer');
  await composer.getByLabel('Proveedor de IA').selectOption('custom-demo');
  await composer.getByLabel('Modelo').selectOption('declared');
  const details = composer.locator('.assistant-model-details');
  await details.getByText('Capacidades del modelo', { exact: true }).press('Enter');
  const advanced = 'Streaming con soporte declarado, sin comprobar aquí; salida estructurada sin habilitar para este modelo; herramientas con soporte declarado, sin comprobar aquí.';
  await expect(details.getByText(advanced, { exact: true })).toBeVisible();
  await expect(details.getByText(/La generación se comprueba al consultar/u)).toBeVisible();
  await composer.getByLabel('Modelo').selectOption('responded');
  await expect(details.getByText(advanced, { exact: true })).toBeVisible();
  await expect(details.getByText(/Se recibió una respuesta del proveedor para el modelo solicitado en esta instancia/u)).toBeVisible();
  await expect(details.getByText(/disponible y verificada/u)).toHaveCount(0);
  for (const id of ['legacy', 'future', 'malformed']) {
    await composer.getByLabel('Modelo').selectOption(id);
    await expect(details.getByText(/Streaming sin verificar para este modelo/u)).toBeVisible();
    await expect(details.getByText(/con soporte declarado|disponible y verificada|Se recibió una respuesta del proveedor/u)).toHaveCount(0);
    await expect(composer.getByLabel('Modelo').locator('option[value="' + id + '"]')).not.toContainText('Verificado en esta instancia');
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(submissions).toEqual([]);
});

test('OpenAI previews and sends the same text and requires fresh confirmation after editing', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: {
    selectionRequired: true,
    providers: [{
      id: 'openai', label: 'OpenAI API', status: 'configured', configured: true,
      models: [{ id: 'synthetic-model', status: 'configured', capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false }, capabilitySupport: { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' } }],
    }],
  } }));
  await page.route('**/api/v1/assistant/chat', (route) => route.fulfill({ json: {
    data: { provider: 'openai', answer: 'Respuesta sintética', model: 'synthetic-model' },
  } }));
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await page.getByLabel('Modelo').selectOption('synthetic-model');
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  const preview = page.getByRole('region', { name: 'Antes de enviar a OpenAI' });
  const confirm = preview.getByRole('checkbox');
  const submit = page.getByRole('button', { name: 'Enviar consulta a OpenAI', exact: true });
  await question.fill('  ¿Qué es un presupuesto?  ');
  const skipLink = page.getByRole('link', { name: 'Saltar al contenido principal' });
  await skipLink.focus();
  await expect(skipLink).toBeInViewport();
  await question.focus();
  await expect(skipLink).not.toBeInViewport();

  await expect(preview.getByText('¿Qué es un presupuesto?', { exact: true })).toBeVisible();
  expect(await preview.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await confirm.check();
  await question.fill('  ¿Qué es el ahorro?  ');
  await expect(confirm).not.toBeChecked();
  await expect(submit).toBeDisabled();
  await confirm.check();
  const request = page.waitForRequest('**/api/v1/assistant/chat');
  await submit.click();
  const payload = (await request).postDataJSON();
  expect(payload).toMatchObject({ provider: 'openai', model: 'synthetic-model', question: '¿Qué es el ahorro?' });
  await expect(confirm).not.toBeChecked();
});

test('SearXNG preview keeps the query separate and invalidates affected consent', async ({ page }) => {
  await page.route('**/api/v1/assistant/web-search/status', (route) => route.fulfill({ json: {
    enabled: true, provider: 'SearXNG', explicitConsentRequired: true, toolCallingRequired: true, maximumResults: 5,
  } }));
  await page.goto('/assistant');
  const query = page.getByLabel('Consulta exacta que se enviará');
  const preview = page.getByRole('region', { name: 'Antes de enviar a SearXNG' });
  await query.fill('  estadísticas públicas  ');
  await expect(preview.getByText('estadísticas públicas', { exact: true })).toBeVisible();
  await expect(preview.getByText(/No se adjuntan datos de tu presupuesto/)).toBeVisible();
  const confirm = preview.getByRole('checkbox');
  await confirm.check();
  await page.getByLabel(/Dominios oficiales permitidos/).fill('boe.es');
  await expect(confirm).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Buscar y sintetizar fuentes' })).toBeDisabled();
});

test('an unavailable local model preserves the draft and explains how to retry manually', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: { providers: [{
    id: 'ollama', label: 'Ollama local', status: 'available', configured: true, capabilities,
    models: [{ id: 'synthetic-local', status: 'available', capabilities,
      capabilitySupport: { streaming: 'unsupported', structuredOutput: 'unsupported', toolCalling: 'unsupported' } }],
  }] } }));
  const requests: unknown[] = [];
  await page.route('**/api/v1/assistant/chat', async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.fulfill({ status: 503, json: {
      error: { code: 'AI_UNAVAILABLE', message: 'Ollama no ha podido completar la explicación local.' },
    } });
    return route.fulfill({ json: { data: { provider: 'ollama', model: 'synthetic-local', answer: 'Respuesta local sintética.' } } });
  });
  await page.goto('/assistant');
  const provider = page.getByLabel('Proveedor de IA');
  const model = page.getByLabel('Modelo');
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  const send = page.getByRole('button', { name: 'Consultar en local' });
  await provider.selectOption('ollama');
  await model.selectOption('synthetic-local');
  await question.fill('¿Qué gastos registré?');
  await send.press('Enter');
  const alert = page.locator('.assistant-composer').getByRole('alert');
  await expect(alert).toContainText('Comprueba que Ollama está en ejecución y que el modelo elegido está instalado');
  await expect(alert).toContainText('Consultar en local');
  await expect(question).toHaveValue('¿Qué gastos registré?');
  await expect(provider).toHaveValue('ollama');
  await expect(model).toHaveValue('synthetic-local');
  await expect(send).toBeEnabled();
  expect(requests).toHaveLength(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await send.press('Enter');
  await expect(page.getByText('Respuesta local sintética.', { exact: true })).toBeVisible();
  expect(requests).toEqual([requests[0], requests[0]]);
});

test('rechecks Ollama without resending or losing the draft, with keyboard focus at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  const capabilitySupport = { streaming: 'unsupported', structuredOutput: 'unsupported', toolCalling: 'unsupported' };
  let status = 'model_missing';
  let fail = false;
  let requestCount = 0;
  let submissions = 0;
  let modelId = 'synthetic-local';
  let unlock: (() => void) | undefined;
  await page.route('**/api/v1/assistant/chat', async (route) => { submissions++; await route.abort(); });
  await page.route('**/api/v1/assistant/status', async (route) => {
    expect(route.request().method()).toBe('GET');
    requestCount++;
    if (requestCount === 2) await new Promise<void>((resolve) => { unlock = resolve; });
    if (fail) return route.fulfill({ status: 503, json: { error: { message: 'Estado local no disponible.' } } });
    return route.fulfill({ json: { providers: [{
      id: 'ollama', label: 'Ollama local', status, configured: true, capabilities,
      models: [{ id: modelId, status, capabilities, capabilitySupport,
        evidence: { schemaVersion: 1, observation: status === 'available' ? 'local-model-detected' : 'none', advanced: { streaming: 'unknown', structuredOutput: 'unknown', toolCalling: 'unknown' } } }],
    }] } });
  });

  await page.goto('/assistant');
  const composer = page.locator('.assistant-composer');
  const provider = composer.getByLabel('Proveedor de IA');
  const model = composer.locator('select').nth(1);
  const question = composer.getByRole('textbox', { name: 'Pregunta', exact: true });
  const month = composer.getByLabel('Mes a analizar');
  const retry = composer.getByRole('button', { name: 'Volver a comprobar Ollama' });
  const send = composer.getByRole('button', { name: 'Consultar en local' });
  await provider.selectOption('ollama');
  await expect(model).toHaveValue('');
  await expect(composer.getByText('El modelo configurado no está instalado en Ollama.', { exact: false })).toBeVisible();
  await expect(composer.getByText(/^Ollama no está disponible/u)).toHaveCount(0);
  await model.selectOption('synthetic-local');
  await month.fill('2026-03');
  await question.fill('Borrador local sintético');
  await expect(send).toBeDisabled();
  await expect(composer.getByText('El modelo configurado no está instalado en Ollama.', { exact: false })).toBeVisible();

  await retry.press('Enter');
  await expect(retry).toBeFocused();
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(composer.getByText('Comprobando Ollama…', { exact: true })).toBeVisible();
  await retry.press('Enter');
  await expect.poll(() => requestCount).toBe(2);
  await expect.poll(() => Boolean(unlock)).toBe(true);
  unlock?.();
  await expect(retry).toBeEnabled();
  await expect(send).toBeDisabled();
  await expect(retry).toBeFocused();

  status = 'unavailable'; fail = true;
  await retry.press('Enter');
  await expect(composer.getByRole('alert')).toContainText('No se pudo consultar la disponibilidad de los proveedores');
  await expect(composer.getByRole('button', { name: 'Reintentar proveedores' })).toHaveCount(0);
  await expect(retry).toBeFocused();

  fail = false;
  await retry.press('Enter');
  await expect(composer.getByText(/Ollama no está disponible/u)).toBeVisible();
  await expect(send).toBeDisabled();

  status = 'available';
  await retry.press('Enter');
  await expect(send).toBeEnabled();
  await expect(composer.getByText('Ollama detecta el modelo seleccionado.', { exact: true })).toBeVisible();
  await expect(retry).toBeFocused();
  await expect(provider).toHaveValue('ollama');
  await expect(model).toHaveValue('synthetic-local');
  await expect(month).toHaveValue('2026-03');
  await expect(question).toHaveValue('Borrador local sintético');

  modelId = 'replacement';
  await retry.press('Enter');
  await expect(model).toHaveValue('');
  await expect(send).toBeDisabled();
  await expect(question).toHaveValue('Borrador local sintético');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(requestCount).toBe(6);
  expect(submissions).toBe(0);
});

test('custom destinations isolate drafts and require fresh approval', async ({ page }) => {
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  const capabilitySupport = { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' };
  const providers = ['one', 'two'].map(name => ({
    id: 'custom-' + name, label: name + '.example', configured: true, status: 'configured', capabilities,
    models: [{ id: 'demo', status: 'configured', capabilities, capabilitySupport }],
  }));
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { providers } }));
  await page.route('**/api/v1/assistant/chat', route => route.fulfill({ json: {
    data: { provider: 'custom-one', model: 'demo', answer: 'Respuesta sintética' },
  } }));
  await page.goto('/assistant');
  const provider = page.getByLabel('Proveedor de IA');
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  const confirmation = page.getByLabel(/Confirmo que este texto/);
  await question.fill('Privado');
  await provider.selectOption('custom-one');
  await expect(question).toHaveValue('');
  await page.getByLabel('Modelo').selectOption('demo');
  await question.fill('Pregunta pública');
  await confirmation.check();
  await provider.selectOption('custom-two');
  await expect(question).toHaveValue('');
  await expect(confirmation).not.toBeChecked();
  await provider.selectOption('custom-one');
  await page.getByLabel('Modelo').selectOption('demo');
  await expect(question).toHaveValue('Pregunta pública');
  await expect(confirmation).not.toBeChecked();
  await confirmation.check();
  const request = page.waitForRequest('**/api/v1/assistant/chat');
  await page.getByRole('button', { name: 'Enviar consulta a one.example' }).click();
  expect((await request).postDataJSON()).toEqual({
    provider: 'custom-one', model: 'demo', publicDataConfirmed: true, question: 'Pregunta pública',
  });
  await expect(page.getByRole('heading', { name: 'Respuesta de one.example' })).toBeVisible();
  await page.getByLabel('Solo local para esta consulta').check();
  await expect(provider).toHaveValue('');
  await expect(provider.locator('option[value="custom-one"]')).toHaveCount(0);
  await expect(question).toHaveValue('Privado');
});

test('explains only the local OpenAI limit and requires a new confirmation and send', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: {
    selectionRequired: true,
    providers: [{
      id: 'openai', label: 'OpenAI API', status: 'configured', configured: true,
      models: [{ id: 'synthetic-model', status: 'configured', capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false }, capabilitySupport: { streaming: 'unsupported', structuredOutput: 'unsupported', toolCalling: 'unsupported' } }],
    }],
  } }));
  const cases = [
    { seconds: '22', text: 'Espera al menos 22 segundos.' },
    { seconds: '1', text: 'Espera al menos 1 segundo.' },
    { seconds: '60', text: 'Espera al menos 60 segundos.' },
    { seconds: '61', text: 'Vuelve a intentarlo más tarde.' },
    { seconds: '1.5', text: 'Vuelve a intentarlo más tarde.' },
    { seconds: undefined, text: 'Vuelve a intentarlo más tarde.' },
    { seconds: '22', code: 'AI_PROVIDER_REQUEST_FAILED', text: 'El servicio externo rechazó la consulta.' },
  ];
  const requests: unknown[] = [];
  await page.route('**/api/v1/assistant/chat', async (route) => {
    const current = cases[requests.length];
    requests.push(route.request().postDataJSON());
    if (!current) return route.fulfill({ json: {
      data: { provider: 'openai', answer: 'Respuesta pública sintética', model: 'synthetic-model' },
    } });
    return route.fulfill({
      status: 429, headers: current.seconds === undefined ? {} : { 'Retry-After': current.seconds }, json: {
        error: {
          code: current.code ?? 'AI_PROVIDER_RATE_LIMITED',
          message: current.code ? current.text : 'Se ha alcanzado el límite local de uso de OpenAI. Vuelve a intentarlo después del intervalo indicado.',
        },
      },
    });
  });
  await page.goto('/assistant');
  const provider = page.getByLabel('Proveedor de IA');
  const model = page.getByLabel('Modelo');
  const question = page.getByRole('textbox', { name: 'Pregunta', exact: true });
  const confirmation = page.getByRole('region', { name: 'Antes de enviar a OpenAI' }).getByRole('checkbox');
  const send = page.getByRole('button', { name: 'Enviar consulta a OpenAI', exact: true });
  const alert = page.locator('.assistant-composer').getByRole('alert');
  await provider.selectOption('openai');
  await model.selectOption('synthetic-model');
  await question.fill('¿Qué es el ahorro?');

  for (const [index, current] of cases.entries()) {
    await confirmation.press('Space');
    await expect(confirmation).toBeChecked();
    expect(requests).toHaveLength(index);
    await send.press('Enter');
    await expect(alert).toContainText(current.text);
    if (!current.code && !current.text.includes('segundo')) await expect(alert).not.toContainText(/\d/u);
    if (current.code) await expect(alert).not.toContainText('límite local');
    await expect(confirmation).not.toBeChecked();
    await expect(send).toBeDisabled();
    await expect(provider).toHaveValue('openai');
    await expect(model).toHaveValue('synthetic-model');
    await expect(question).toHaveValue('¿Qué es el ahorro?');
    expect(requests).toHaveLength(index + 1);
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await confirmation.press('Space');
  expect(requests).toHaveLength(cases.length);
  await send.press('Enter');
  await expect(page.getByText('Respuesta pública sintética')).toBeVisible();
  expect(requests).toEqual(Array(cases.length + 1).fill({
    provider: 'openai', model: 'synthetic-model', question: '¿Qué es el ahorro?', publicDataConfirmed: true,
  }));
});

test('drafting with a public model and searching require distinct approvals', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const provider = 'custom-demo';
  const model = 'public-model';
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { providers: [{
    id: provider, label: 'Demo (demo.example)', status: 'configured', configured: true,
    models: [{ id: model, status: 'configured' }],
  }] } }));
  await page.route('**/api/v1/assistant/web-search/status', route => route.fulfill({ json: {
    enabled: true, provider: 'SearXNG', explicitConsentRequired: true, toolCallingRequired: true, maximumResults: 5,
  } }));
  const drafts: unknown[] = [];
  const searches: unknown[] = [];
  const suggestion = 'AEAT calendario IRPF 2025';
  await page.route('**/api/v1/assistant/chat', route => {
    drafts.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { provider, model, suggestion } } });
  });
  await page.route('**/api/v1/assistant/web-search', route => {
    searches.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { error: { message: 'Servicio no disponible' } } });
  });
  await page.goto('/assistant');
  const query = page.getByLabel('Consulta exacta que se enviará');
  await query.fill('consulta anterior');
  const consent = page.getByLabel(/Autorizo enviar esta consulta a SearXNG/);
  await consent.check();
  await page.getByText('Preparar una consulta con IA (opcional)').click();
  await page.getByLabel('Proveedor y modelo para el borrador').selectOption({ index: 1 });
  const topic = page.getByLabel('Tema público');
  await topic.fill('Renta');
  const approve = page.getByLabel(/Confirmo que el tema es público/);
  await approve.check();
  await topic.fill('Renta 2025');
  await expect(approve).not.toBeChecked();
  const propose = page.getByRole('button', { name: 'Proponer consulta' });
  await expect(propose).toBeDisabled();
  await approve.check();
  await propose.click();
  await page.getByRole('button', { name: 'Usar propuesta sin buscar' }).click();
  expect(drafts).toEqual([{ provider, model, intent: 'web-search-draft', question: 'Renta 2025', publicDataConfirmed: true }]);
  await expect(approve).not.toBeChecked();
  await expect(query).toHaveValue(suggestion);
  await expect(query).toBeFocused();
  await expect(consent).not.toBeChecked();
  expect(searches).toEqual([]);
  await query.fill(suggestion + ' España');
  await consent.check();
  await page.getByRole('button', { name: 'Buscar y sintetizar fuentes' }).click();
  await expect(page.getByText('Servicio no disponible', { exact: true })).toBeVisible();
  expect(searches).toEqual([{ consent: true, mode: 'general', domains: [], query: suggestion + ' España' }]);
  await expect(consent).not.toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

for (const { localStatus, configured, missing } of [
  { localStatus: 'disabled', configured: false, missing: true },
  { localStatus: 'unavailable', configured: true, missing: false },
  { localStatus: 'unavailable', configured: false, missing: false },
] as const) {
  test('explains provider setup before selection: ' + localStatus + '/' + configured, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
    let checks = 0;
    let submissions = 0;
    await page.route('**/api/v1/assistant/chat', async route => { submissions += 1; await route.abort(); });
    await page.route('**/api/v1/assistant/status', route => {
      checks += 1;
      return route.fulfill({ json: { providers: [
        { id: 'ollama', label: 'Ollama local', status: localStatus, configured, models: [], capabilities },
        { id: 'openai', label: 'OpenAI API', status: 'not_configured', configured: false, models: [], capabilities },
      ] } });
    });
    await page.goto('/assistant');
    const composer = page.locator('.assistant-composer');
    const provider = composer.getByLabel('Proveedor de IA');
    await expect(provider.locator('option[value="ollama"]')).toHaveCount(1);
    await expect(provider).toHaveValue('');
    const setup = composer.getByRole('status').filter({ hasText: 'No hay proveedores habilitados y configurados.' });
    if (missing) {
      await expect(setup).toContainText('Puedes seguir usando las tareas sin IA.');
      await expect(composer.getByRole('link', { name: 'Revisar el estado de los servicios' })).toHaveAttribute('href', '/settings#settings-services');
      await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
      await page.getByText('Planificar mi dinero', { exact: true }).press('Enter');
      await expect(page.getByRole('link', { name: 'Revisar objetivo', exact: true })).toBeVisible();
      await composer.getByRole('checkbox', { name: 'Solo local para esta consulta' }).press('Space');
      await expect(composer.getByRole('status').filter({ hasText: 'No hay un proveedor local habilitado y configurado.' })).toBeVisible();
    } else {
      await expect(setup).toHaveCount(0);
    }
    await expect(composer.getByRole('button', { name: 'Consultar en local' })).toBeDisabled();
    expect(checks).toBe(1);
    expect(submissions).toBe(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}

test('checks one declared capability on request and keeps the private draft out of the probe', async ({ page }) => {
  const capability = 'streaming';
  const provider = 'custom-test';
  const model = 'demo';
  const calls: unknown[] = [];
  await page.route('**/api/v1/assistant/status', route => route.fulfill({ json: { providers: [{
    id: provider, label: 'Test', configured: true, status: 'configured',
    models: [{ id: model, status: 'configured', capabilities: {
      textGeneration: true, streaming: true, structuredOutput: false, toolCalling: false,
    }, capabilitySupport: { streaming: 'supported', structuredOutput: 'unverified', toolCalling: 'unverified' },
    evidence: { schemaVersion: 1, observation: 'none', advanced: {
      streaming: 'operator-declared', structuredOutput: 'unknown', toolCalling: 'unknown',
    } } }],
  }] } }));
  await page.route('**/api/v1/assistant/check-capability', route => {
    calls.push(route.request().postDataJSON());
    const verifiedAt = Date.now() - 1000;
    return route.fulfill({ json: { observation: { capability, verifiedAt, expiresAt: verifiedAt + 3_600_000 } } });
  });
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption(provider);
  await page.getByLabel('Modelo').selectOption(model);
  await page.getByRole('textbox', { name: 'Pregunta', exact: true }).fill('Texto privado');
  await page.getByText('Capacidades del modelo', { exact: true }).press('Enter');
  expect(calls).toEqual([]);
  await page.getByRole('button', { name: 'Enviar prueba de streaming' }).press('Enter');
  await expect(page.getByText(/Streaming observado en una respuesta válida/)).toBeVisible();
  expect(calls).toEqual([{ provider, model, capability, confirmed: true }]);
});
