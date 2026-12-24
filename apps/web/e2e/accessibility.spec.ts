import { expect, test } from '@playwright/test';
import type { CDPSession, Locator, Page } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';

test.beforeEach(async ({ page, request }) => {
  const reset = await request.post(fixtureApi + '/__test__/reset');
  expect(reset.ok()).toBe(true);
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
});

const sections = [
  { route: '/', heading: 'Resumen financiero' },
  { route: '/movements', heading: 'Movimientos' },
  { route: '/accounts', heading: 'Cuentas' },
  { route: '/patrimony', heading: 'Patrimonio y documentos' },
  { route: '/reports', heading: 'Informes' },
  { route: '/budgets', heading: 'Presupuestos' },
  { route: '/planning', heading: 'Planificación' },
  { route: '/intelligence', heading: 'Inteligencia financiera' },
  { route: '/review', heading: 'Revisión financiera' },
  { route: '/goals', heading: 'Objetivos' },
  { route: '/assistant', heading: 'Asistente' },
  { route: '/settings', heading: 'Configuración' },
] as const;

type AuditRoute = (typeof sections)[number]['route'];

// The reset fixture has deterministic initial states, including deliberate 404s
// where no synthetic endpoint exists. A heading alone is not data readiness.
// Wait for the final rendered controls/data (or the specific fixture fallback)
// before taking the forward and reverse focus inventories.
const readyMarkers: Record<AuditRoute, (page: Page) => readonly Locator[]> = {
  '/': (page) => [
    page.getByRole('heading', { name: 'Balance del periodo', exact: true }),
    page.locator('.monthly-trend-panel tbody tr').first(),
    page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar', exact: true }),
    page.locator('.decision-forecast').getByText('Compromiso sintético', { exact: true }).first(),
    page.getByRole('heading', { name: 'Sin alertas de límite', exact: true }),
  ],
  '/movements': (page) => [
    page.getByRole('table', { name: 'Movimientos de la página actual' }).getByText('Supermercado sintético', { exact: true }),
    page.getByRole('button', { name: 'Preparar exportación' }),
  ],
  '/accounts': (page) => [
    page.getByRole('heading', { name: 'Cuenta sintética', exact: true }),
    page.getByRole('button', { name: 'Ver movimientos de Cuenta sintética', exact: true }),
  ],
  '/patrimony': (page) => [
    // The base fixture has no wealth/documents endpoint: wait for both explicit retries.
    page.getByRole('button', { name: 'Reintentar inventario', exact: true }),
    page.getByRole('button', { name: 'Reintentar justificantes', exact: true }),
  ],
  '/reports': (page) => [
    page.getByRole('heading', { name: 'Periodo actual y anterior', exact: true }),
    page.getByRole('button', { name: 'Preparar exportación' }),
    page.locator('details.report-cpi > summary').filter({ hasText: /^Comparar gasto con el IPC$/ }),
  ],
  '/budgets': (page) => [
    page.getByRole('columnheader', { name: 'Disponible', exact: true }),
    page.getByRole('row').filter({ hasText: 'Alimentación sintética' }),
    page.locator('article').filter({ has: page.getByRole('heading', { name: 'Alertas presupuestarias locales', exact: true }) })
      .getByRole('alert').filter({ hasText: 'Ruta sintética no disponible.' }),
  ],
  '/planning': (page) => [
    page.getByRole('heading', { name: 'Pagos recurrentes detectados (1)', exact: true }),
    page.getByRole('heading', { name: 'Sugerencias de categoría (1)', exact: true }),
    page.getByText('Todavía no hay deudas registradas.', { exact: false }),
    page.locator('article').filter({ has: page.getByRole('heading', { name: 'Propuestas personalizadas y simulaciones', exact: true }) })
      .getByRole('alert').filter({ hasText: 'Ruta sintética no disponible.' }),
  ],
  '/intelligence': (page) => [
    page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar', exact: true }),
    page.getByRole('heading', { name: 'Comercio nuevo para revisar: Supermercado sintético', exact: true }),
  ],
  '/review': (page) => [
    page.getByText('Todavía no hay revisiones guardadas.', { exact: true }),
    page.getByRole('button', { name: 'Iniciar revisión', exact: true }),
  ],
  '/goals': (page) => [
    page.getByRole('heading', { name: 'Tus objetivos (0)', exact: true }),
    page.getByRole('heading', { name: 'Compromisos guardados (0)', exact: true }),
    page.locator('.goals-agenda-panel .agenda-list').getByText('Compromiso sintético', { exact: true }),
  ],
  '/assistant': (page) => [
    page.getByRole('combobox', { name: 'Proveedor de IA', exact: true }),
    page.getByRole('button', { name: 'Reintentar disponibilidad', exact: true }),
  ],
  '/settings': (page) => [
    page.getByRole('combobox', { name: 'Tema', exact: true }),
    page.getByRole('combobox', { name: 'Presupuesto disponible', exact: true }),
    page.getByText('Presupuesto sintético', { exact: true }).filter({ visible: true }).first(),
    page.getByRole('button', { name: 'Restablecer preferencias locales', exact: true }),
  ],
};

async function expectSectionReady(page: Page, route: AuditRoute) {
  await expect(page.getByRole('status').filter({ hasText: /^Conexión local$/ })).toBeVisible();
  for (const marker of readyMarkers[route](page)) {
    await expect(marker, route + ' fixture did not reach its expected rendered state').toBeVisible();
  }
  if (route !== '/budgets') {
    await expect(page.getByRole('radio', { name: 'Todas las cuentas abiertas', exact: true })).toBeChecked();
  }
  if (route === '/assistant') {
    await expect(page.getByRole('combobox', { name: 'Proveedor de IA', exact: true })).toBeEnabled();
  }
  if (route === '/settings') {
    await expect(page.getByRole('combobox', { name: 'Presupuesto disponible', exact: true })).toHaveValue('a'.repeat(64));
    await expect(page.getByRole('combobox', { name: 'Tema', exact: true })).toHaveValue('system');
    await expect(page.getByRole('button', { name: 'Actualizar diagnóstico', exact: true })).toHaveAttribute('aria-disabled', 'false');
    await expect(page.getByRole('button', { name: 'Restablecer preferencias locales', exact: true })).toBeEnabled();
  }
  await expect(page.locator('.loading-state').filter({ visible: true })).toHaveCount(0);
}

test('critical application sections retain basic accessible semantics', async ({ page }) => {
  for (const section of sections) {
    await page.goto(section.route);
    await expect(page.getByRole('heading', { name: section.heading, level: 1 })).toBeVisible();
    await expectSectionReady(page, section.route);
    await expect(page.locator('html'), section.route + ' is rendered in Spanish').toHaveAttribute('lang', /^es(?:-|$)/i);
    await expect(page.getByRole('main'), section.route + ' must expose one main landmark').toHaveCount(1);

    // Check the browser-computed name, not textContent (e.g. select options are not its name).
    const controls = page.locator(
      ':is(button, [role="button"], a[href], [role="link"], input:not([type="hidden"]), select, textarea):not([aria-hidden="true"], [aria-hidden="true"] *, [inert], [inert] *)',
    ).filter({ visible: true });
    expect(await controls.count(), section.route + ' must render interactive controls').toBeGreaterThan(0);
    for (const control of await controls.all()) {
      await expect(control, section.route + ' has an unnamed visible control').toHaveAccessibleName(/\S/u, { timeout: 1_000 });
    }
    await expect(page.locator('img:not([alt])').filter({visible: true}), section.route + ' has images without alt text').toHaveCount(0);
  }
});

test('the accessible-name check does not mistake an option label for a select label', async ({ page }) => {
  await page.setContent('<select><option>Visible but not a name</option></select>');
  await expect(page.getByRole('combobox')).toBeVisible();
  await expect(page.getByRole('combobox')).not.toHaveAccessibleName(/\S/u);
  await page.setContent('<label for="currency">Divisa</label><select id="currency"><option>Euro</option></select>');
  await expect(page.getByRole('combobox')).toHaveAccessibleName('Divisa');
});

test('keyboard users can reach a visible control with a visible focus indicator', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
  await page.keyboard.press('Tab');
  const focused = page.locator(':focus');
  await expect(focused).toBeVisible();
  const outlineWidth = await focused.evaluate((element) => getComputedStyle(element).outlineWidth);
  const outlineStyle = await focused.evaluate((element) => getComputedStyle(element).outlineStyle);
  expect(parseFloat(outlineWidth), 'focused control must have a visible outline').toBeGreaterThan(0);
  expect(outlineStyle).not.toBe('none');
});

async function installFocusIdentity(page: Page) {
  await page.evaluate(() => {
    const ids = new WeakMap<Element, string>();
    let serial = 0;
    document.addEventListener('focusin', (event) => {
      if (!(event.target instanceof HTMLElement)) return;
      let id = ids.get(event.target);
      if (!id) {
        id = String(++serial);
        ids.set(event.target, id);
      }
      event.target.dataset.auditFocusId = id;
    });
  });
}

async function enableNativeFocusIdentity(page: Page): Promise<CDPSession> {
  const accessibility = await page.context().newCDPSession(page);
  await accessibility.send('Accessibility.enable');
  return accessibility;
}

async function nativeFocusIdentity(accessibility: CDPSession): Promise<string | undefined> {
  // Native date controls expose multiple independent sequential focus targets behind one DOM input;
  // the browser accessibility tree distinguishes those targets, with stable ids after enable().
  const { nodes } = await accessibility.send('Accessibility.getFullAXTree');
  return nodes.findLast(node =>
    (node.role?.value === 'spinbutton' || node.role?.value === 'button') &&
    node.properties?.some(property => property.name === 'focused' && property.value.value === true),
  )?.nodeId;
}

async function traverseTo(page: Page, accessibility: CDPSession, destination: Locator, direction: 'Tab' | 'Shift+Tab') {
  const started = await page.locator(':focus').getAttribute('data-audit-focus-id');
  if (!started) return { outcome: 'missing-start', visited: [] as string[] };
  const expected = await destination.getAttribute('data-audit-endpoint');
  if (!expected) return { outcome: 'missing-destination', visited: [started] };
  const seen = new Set([started]);
  const visited = [started];
  for (let step = 0; step < 150; step += 1) {
    await page.keyboard.press(direction);
    const state = await page.evaluate(async () => {
      const transitions = document.getAnimations().filter(
        (animation) => animation.effect?.getComputedTiming().endTime !== Infinity,
      );
      for (let frame = 0; frame < 20 && transitions.some((animation) => animation.playState === 'running'); frame += 1) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      const node = document.activeElement;
      if (!(node instanceof HTMLElement) || node === document.body) return { id: null, endpoint: null, hidden: true };
      const box = node.getBoundingClientRect();
      const withinViewport = box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
      const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2;
      const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
      const top = withinViewport ? document.elementFromPoint(x, y) : null;
      const hidden = !top || (top !== node && !node.contains(top) && !top.contains(node));
      const label = node.getAttribute('aria-label') || node.id || node.tagName;
      const nativeDateControl = node instanceof HTMLInputElement && ['date', 'month', 'time', 'datetime-local', 'week'].includes(node.type);
      return { id: node.dataset.auditFocusId ?? null, endpoint: node.dataset.auditEndpoint ?? null, hidden, label, nativeDateControl };
    });
    if (!state.id) return { outcome: 'left-before-destination', visited };
    if (state.hidden) return { outcome: 'hidden-focus', visited, at: state.label };
    const segment = state.nativeDateControl ? await nativeFocusIdentity(accessibility) : null;
    if (segment === undefined) return { outcome: 'unidentified-native-focus', visited, at: state.label };
    const id = segment ? state.id + ':' + segment : state.id;
    if (seen.has(id)) return { outcome: 'unexpected-cycle', visited, at: state.label };
    visited.push(id);
    seen.add(id);
    if (state.endpoint === expected) return { outcome: 'reached-destination', visited };
  }
  return { outcome: 'step-limit', visited };
}

test('document focus reaches its last destination and returns at the 400% zoom equivalent', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 320, height: 256 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const accessibility = await enableNativeFocusIdentity(page);
  for (const section of sections) {
    await page.goto(section.route);
    await expect(page.getByRole('heading', { name: section.heading, level: 1 })).toBeVisible();
    await expectSectionReady(page, section.route);
    const start = page.getByRole('link', { name: 'Saltar al contenido principal' });
    await start.evaluate((node) => { node.setAttribute('data-audit-endpoint', 'start'); });
    // The footer is after all product controls. Appending a test-only marker neither guesses
    // the last enabled control in each state nor treats a body focus or early cycle as success.
    await page.locator('.app-footer').evaluate((footer) => {
      const marker = document.createElement('button');
      marker.type = 'button';
      marker.textContent = 'Fin de prueba';
      marker.dataset.auditEndpoint = 'end';
      footer.append(marker);
    });
    const end = page.getByRole('button', { name: 'Fin de prueba' });
    await expect(end).toBeVisible();
    await installFocusIdentity(page);
    for (const theme of ['dark', 'light'] as const) {
      const scope = section.route + ' / ' + theme;
      await page.evaluate((selected) => { document.documentElement.dataset.theme = selected; }, theme);
      // A closed page must have no active modal focus loop. Modal cycling/escape is checked separately.
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await start.focus();
      const forward = await traverseTo(page, accessibility, end, 'Tab');
      expect(forward.outcome, scope + ' forward ' + JSON.stringify(forward)).toBe('reached-destination');
      await expect(end).toBeFocused();
      const reverse = await traverseTo(page, accessibility, start, 'Shift+Tab');
      expect(reverse.outcome, scope + ' reverse ' + JSON.stringify(reverse)).toBe('reached-destination');
      await expect(start).toBeFocused();
      expect(reverse.visited, scope + ' must reach the same controls in reverse order').toEqual([...forward.visited].reverse());
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, scope + ' reflow overflow').toBeLessThanOrEqual(1);
    }
  }
});


test('the goals readiness gate does not accept a rendered heading while its data is still held', async ({ page }) => {
  let release!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/api\/v1\/planning\?month=/u, async (route) => {
    markStarted();
    await held;
    await route.continue();
  });
  await page.goto('/goals');
  await started;
  await expect(page.getByRole('heading', { name: 'Objetivos', level: 1 })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Cargando objetivos y compromisos locales' })).toBeVisible();
  let ready = false;
  const gate = expectSectionReady(page, '/goals').then(() => { ready = true; });
  try {
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(page.getByRole('heading', { name: 'Tus objetivos (0)', exact: true })).toHaveCount(0);
    expect(ready).toBe(false);
  } finally {
    release();
    await gate;
  }
  expect(ready).toBe(true);
});

test('a focus cycle between two ordinary buttons does not count as leaving the page', async ({ page }) => {
  await page.setContent('<button data-audit-endpoint="start">Inicio</button><button>Segundo</button><button data-audit-endpoint="end">Fin</button>');
  await installFocusIdentity(page);
  await page.getByRole('button', { name: 'Segundo' }).evaluate((second) => {
    second.addEventListener('keydown', (event) => {
      if (!(event instanceof KeyboardEvent) || event.key !== 'Tab') return;
      event.preventDefault();
      (second.previousElementSibling as HTMLElement).focus();
    });
  });
  await page.getByRole('button', { name: 'Inicio' }).focus();
  const end = page.getByRole('button', { name: 'Fin' });
  const accessibility = await enableNativeFocusIdentity(page);
  const result = await traverseTo(page, accessibility, end, 'Tab');
  expect(result.outcome).toBe('unexpected-cycle');
  await expect(end).not.toBeFocused();
});

test('native month segments can be traversed but cannot stand in for the destination', async ({ page }) => {
  await page.setContent(
    '<button data-audit-endpoint="start">Inicio</button><input type="month" aria-label="Mes" value="2026-03">' +
    '<button data-audit-endpoint="end">Fin</button>',
  );
  await installFocusIdentity(page);
  const start = page.getByRole('button', { name: 'Inicio' });
  const end = page.getByRole('button', { name: 'Fin' });
  const accessibility = await enableNativeFocusIdentity(page);
  await start.focus();
  const forward = await traverseTo(page, accessibility, end, 'Tab');
  expect(forward.outcome).toBe('reached-destination');
  expect(forward.visited.length).toBeGreaterThan(3);
  const reverse = await traverseTo(page, accessibility, start, 'Shift+Tab');
  expect(reverse.outcome).toBe('reached-destination');
  expect(reverse.visited).toEqual([...forward.visited].reverse());

  await page.locator('input').evaluate((input) => {
    input.addEventListener('keydown', (event) => {
      if (event instanceof KeyboardEvent && event.key === 'Tab') event.preventDefault();
    });
  });
  const blocked = await traverseTo(page, accessibility, end, 'Tab');
  expect(blocked.outcome).toBe('unexpected-cycle');
  await expect(end).not.toBeFocused();
});

for (const state of ['success', 'empty', 'loading', 'error'] as const) {
  test('Movimientos accessibility fixture proves the ' + state + ' state before inspecting controls', async ({ page }) => {
    let recover = false;
    let started: (() => void) | undefined;
    let resume: (() => void) | undefined;
    const queued = new Promise<void>((resolve) => { started = resolve; });
    const waiting = new Promise<void>((resolve) => { resume = resolve; });
    await page.route(/\/api\/v1\/transactions(?:\?|$)/, async (route) => {
      if (state === 'loading') {
        started?.();
        await waiting;
      }
      if (state === 'empty') {
        const original = await route.fetch();
        const json = (await original.json()) as Record<string, unknown> & { pagination?: Record<string, unknown> };
        await route.fulfill({ response: original, json: { ...json, data: [], pagination: { ...json.pagination, total: 0 } } });
      } else if (state === 'error' && !recover) {
        await route.fulfill({ status: 503, json: { error: { message: 'Fallo sintético del registro.' } } });
      } else {
        await route.continue();
      }
    });
    try {
      await page.goto('/movements');
      await expect(page.getByRole('heading', { name: 'Transacciones', exact: true })).toBeVisible();
      const list = page.getByRole('table', { name: 'Movimientos de la página actual' });
      const empty = page.getByRole('heading', { name: 'No se han encontrado movimientos' });
      if (state === 'loading') {
        await queued;
        await expect(page.getByRole('status').filter({ hasText: 'Actualizando movimientos…' })).toBeVisible();
        await expect(list).toHaveCount(0);
        await expect(empty).toHaveCount(0);
      } else if (state === 'empty') {
        await expect(empty).toBeVisible();
        await expect(list).toHaveCount(0);
      } else if (state === 'error') {
        await expect(page.getByRole('alert').filter({ hasText: 'No se han podido actualizar los datos' })).toBeVisible();
        const retry = page.getByRole('button', { name: 'Reintentar', exact: true });
        await expect(retry).toHaveAccessibleName('Reintentar');
        await expect(list).toHaveCount(0);
        await expect(empty).toHaveCount(0);
        recover = true;
        await retry.press('Enter');
        await expect(list.getByText('Supermercado sintético')).toBeVisible();
      } else {
        await expect(list.getByText('Supermercado sintético')).toBeVisible();
        await expect(list.getByRole('button', { name: 'Editar' }).first()).toHaveAccessibleName('Editar');
        await expect(empty).toHaveCount(0);
      }
      await expect(page.getByRole('searchbox', { name: 'Buscar' })).toHaveAccessibleName('Buscar');
    } finally {
      resume?.();
    }
  });
}

test('confirmation intentionally cycles within the modal and Escape returns focus', async ({ page }) => {
  await page.goto('/settings');
  const opener = page.getByRole('button', { name: 'Restablecer preferencias locales', exact: true });
  await opener.press('Enter');
  const dialog = page.getByRole('alertdialog', { name: '¿Restablecer las preferencias?' });
  const cancel = dialog.getByRole('button', { name: 'Cancelar', exact: true });
  const confirm = dialog.getByRole('button', { name: 'Restablecer preferencias', exact: true });
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('the expanded personal sharing review has named controls and a reachable cancel without sending', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/api/v1/assistant/status', (route) => route.fulfill({ json: {
    selectionRequired: true,
    providers: [{
      id: 'openai', label: 'OpenAI API', status: 'configured', configured: true,
      models: [{ id: 'demo', status: 'configured',
        capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
        capabilitySupport: { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' } }],
    }],
  } }));
  let confirmed = 0;
  let discarded = 0;
  await page.route('**/api/v1/assistant/sharing/discard', (route) => {
    discarded += 1;
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/v1/assistant/sharing', (route) => {
    const body = route.request().postDataJSON();
    if (body.confirmed) { confirmed += 1; return route.abort(); }
    return route.fulfill({ json: {
      confirmationId: 'demo-id', destination: 'example.test', total: 0, delivered: 0,
      input: body.question, instructions: 'Instrucciones fijas',
    } });
  });
  await page.goto('/assistant');
  await page.getByLabel('Proveedor de IA').selectOption('openai');
  await page.getByRole('combobox', { name: 'Modelo', exact: true }).selectOption('demo');
  const panel = page.locator('details.personal-sharing').filter({ hasText: 'Compartir mis datos con OpenAI' });
  await panel.locator('summary').press('Enter');
  const question = panel.getByLabel('Texto de la consulta personal');
  await expect(question).toBeVisible();
  await question.fill('Consulta sintética para comprobar el formulario');
  await panel.getByRole('button', { name: 'Revisar en local' }).press('Enter');
  const approval = panel.getByRole('button', { name: 'Autorizar y enviar una vez' });
  const discard = panel.getByRole('button', { name: 'Descartar revisión' });
  await expect(approval).toBeVisible();
  await expect(discard).toBeVisible();
  for (const control of await panel.locator('button, input, select, textarea, summary').filter({ visible: true }).all()) {
    await expect(control).toHaveAccessibleName(/\S/u);
  }
  await discard.focus();
  await expect(discard).toBeFocused();
  await discard.press('Enter');
  await expect(approval).toHaveCount(0);
  await expect.poll(() => discarded).toBe(1);
  expect(confirmed).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
