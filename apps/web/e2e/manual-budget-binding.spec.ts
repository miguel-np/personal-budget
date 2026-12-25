import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const a = 'a'.repeat(64), b = 'b'.repeat(64);
const initial = 'c'.repeat(64), other = 'd'.repeat(64), returned = 'e'.repeat(64);
type ImportCall = { phase: 'preview' | 'commit'; key: unknown; context: unknown };

function deferredVoid() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test.beforeEach(async ({ request, page }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
});

async function budgets(context: BrowserContext, holdUnknownCommit = false) {
  let key = a;
  let movementContext = initial;
  let revisited = false;
  const calls: ImportCall[] = [];
  const switches: string[] = [];
  const entered = deferredVoid(), release = deferredVoid();
  const available = [{ key: a, name: 'Presupuesto habitual' }, { key: b, name: 'Presupuesto alternativo' }];
  const pageReads = new Map<Page, number>();
  let heldRead: { page: Page; entered: ReturnType<typeof deferredVoid>; release: ReturnType<typeof deferredVoid> } | null = null;
  await context.route('**/api/v1/budgets', async route => {
    const owner = route.request().frame().page();
    pageReads.set(owner, (pageReads.get(owner) ?? 0) + 1);
    // Capture the response when the server would have produced it, rather
    // than reading the live fixture state after the delayed delivery.
    const snapshot = { data: available.map(item => ({ ...item, active: item.key === key })), movementContext };
    if (heldRead?.page === owner) {
      const current = heldRead;
      heldRead = null;
      current.entered.resolve();
      await current.release.promise;
      // The browser may have aborted the superseded request.
      await route.fulfill({ json: snapshot }).catch(() => undefined);
      return;
    }
    await route.fulfill({ json: snapshot });
  });
  function holdNextBudgetRead(page: Page) {
    const read = { page, entered: deferredVoid(), release: deferredVoid() };
    heldRead = read;
    return read;
  }
  await context.route('**/api/v1/budgets/active', route => {
    const next = route.request().postDataJSON().key as string;
    const selected = available.find(item => item.key === next);
    if (!selected) return route.fulfill({ status: 400, json: { error: { code: 'INVALID_BUDGET_SELECTION' } } });
    if (next !== key) {
      key = next;
      revisited ||= next === b;
      movementContext = key === b ? other : revisited ? returned : initial;
    }
    switches.push(key);
    return route.fulfill({ json: { data: { ...selected, active: true } } });
  });
  await context.route(/\/api\/v1\/import\/(?:preview|commit)$/u, async route => {
    const phase = new URL(route.request().url()).pathname.endsWith('/commit') ? 'commit' : 'preview';
    const body = route.request().postDataJSON();
    calls.push({ phase, key: body.expectedBudgetKey, context: body.expectedMovementContext });
    if (body.expectedBudgetKey !== undefined && body.expectedBudgetKey !== key) {
      return route.fulfill({ status: 409, json: { error: { code: 'IMPORT_BUDGET_CHANGED' } } });
    }
    if (body.expectedMovementContext !== undefined && body.expectedMovementContext !== movementContext) {
      return route.fulfill({ status: 409, json: { error: { code: 'MOVEMENT_CONTEXT_CHANGED' } } });
    }
    if (phase === 'commit' && holdUnknownCommit) {
      // Only a synthetic browser fixture is written; simulate a lost browser response.
      expect((await route.fetch()).ok()).toBe(true);
      entered.resolve();
      await release.promise;
      return route.abort('failed');
    }
    return route.continue();
  });
  return { calls, switches, entered, release, holdNextBudgetRead, readsFor: (page: Page) => pageReads.get(page) ?? 0 };
}

async function chooseBudget(settings: Page, key: string): Promise<void> {
  const panel = settings.getByRole('article', { name: 'Presupuesto local activo' });
  await panel.getByRole('combobox', { name: 'Presupuesto disponible' }).selectOption(key);
  await panel.getByRole('button', { name: 'Cambiar presupuesto activo' }).press('Enter');
  await expect(panel.getByText('Activo:', { exact: false })).toContainText(key === a ? 'Presupuesto habitual' : 'Presupuesto alternativo');
}

function manual(page: Page) {
  const section = page.getByRole('region', { name: 'Registro e importación de movimientos' });
  const form = section.locator('form.tool-panel').filter({ has: page.getByRole('heading', { name: 'Registrar movimiento' }) });
  return {
    section, form,
    opener: section.getByRole('button', { name: 'Añadir un movimiento' }),
    concept: form.getByLabel('Concepto', { exact: true }),
    amount: form.getByRole('textbox', { name: /^Importe/ }),
    preview: form.getByRole('button', { name: 'Previsualizar', exact: true }),
    confirm: form.getByRole('button', { name: 'Confirmar y registrar' }),
    reload: section.getByRole('button', { name: 'Recargar aplicación' }),
  };
}

async function enterManual(page: Page) {
  const m = manual(page);
  await m.opener.press('Enter');
  await expect(m.form).toBeVisible();
  await m.concept.fill('Gasto sintético del presupuesto A');
  await m.amount.fill('-12,50');
  return m;
}

test('manual registration sends both original budget preconditions for each explicit request', async ({ context, page, request }) => {
  const f = await budgets(context);
  await page.goto('/movements');
  const m = await enterManual(page);
  await m.preview.press('Enter');
  await expect(m.confirm).toBeEnabled();
  expect.soft(f.calls).toEqual([{ phase: 'preview', key: a, context: initial }]);
  await m.confirm.press('Enter');
  await expect.poll(async () => (await (await request.get(fixture + '/__test__/state')).json()).commitCount).toBe(1);
  expect(f.calls).toEqual([{ phase: 'preview', key: a, context: initial }, { phase: 'commit', key: a, context: initial }]);
});

test('first opening a manual movement from an old screen cannot adopt B identity after a different tab switches', async ({ context, page }) => {
  const f = await budgets(context);
  await page.goto('/movements');
  await expect(page.locator('.transactions-table')).toBeVisible();
  const settings = await context.newPage();
  try {
    await settings.goto('/settings');
    await chooseBudget(settings, b);
    await page.bringToFront();
    const m = manual(page);
    await m.opener.press('Enter');
    await expect(m.section.getByRole('alert')).toContainText(/presupuesto activo cambió|presupuesto activo ha cambiado/u);
    await expect(m.form).toHaveCount(0);
    await expect(m.reload).toBeFocused();
    expect(f.switches).toEqual([b]);
    expect(f.calls).toEqual([]);
  } finally { await settings.close(); }
});

test('returning A to B to A cannot silently renew an old manual preview or commit', async ({ context, page, request }) => {
  const f = await budgets(context);
  await page.goto('/movements');
  const m = await enterManual(page);
  await m.preview.press('Enter');
  await expect(m.confirm).toBeEnabled();
  expect.soft(f.calls).toEqual([{ phase: 'preview', key: a, context: initial }]);
  const settings = await context.newPage();
  try {
    await settings.goto('/settings');
    await chooseBudget(settings, b);
    await chooseBudget(settings, a);
    await page.bringToFront();
    // Two windows may remain visible. If the visibility readback has not
    // invalidated the review, the conditional server write must still reject it.
    if (await m.confirm.isVisible() && await m.confirm.isEnabled()) {
      const result = page.waitForResponse(item => new URL(item.url()).pathname === '/api/v1/import/commit');
      await m.confirm.press('Enter');
      expect.soft((await result).status()).toBe(409);
    }
    const state = await (await request.get(fixture + '/__test__/state')).json();
    expect.soft(state.commitCount).toBe(0);
    await expect(m.section.getByRole('alert')).toContainText(/presupuesto activo cambió|presupuesto activo ha cambiado/u);
    await expect(m.reload).toBeVisible();
    await expect(m.form).toHaveCount(0);
    expect(f.switches).toEqual([b, a]);
    expect(f.calls.filter(call => call.phase === 'preview')).toHaveLength(1);
    expect(f.calls.filter(call => call.phase === 'commit').length).toBeLessThanOrEqual(1);
  } finally { await settings.close(); }
});

test('an admitted manual commit remains pending then indeterminate across remount and changed A activation', async ({ context, page, request }) => {
  const f = await budgets(context, true);
  await page.goto('/movements');
  const m = await enterManual(page);
  await m.preview.press('Enter');
  await expect(m.confirm).toBeEnabled();
  await m.confirm.press('Enter');
  await f.entered.promise;
  const settings = await context.newPage();
  try {
    await page.getByRole('link', { name: 'Personal Budget, ir al resumen' }).press('Enter');
    await expect(page).toHaveURL(/\/$/);
    await settings.goto('/settings');
    await chooseBudget(settings, b);
    await chooseBudget(settings, a);
    await page.bringToFront();
    await page.goBack();
    await expect(m.section.getByText('Confirmando el movimiento.', { exact: false })).toBeVisible();
    // The operation lock remains associated with budget A, but the form
    // itself cannot be admitted for the new activation of that budget.
    expect.soft(await m.form.count()).toBe(0);
    await expect(m.confirm).toHaveCount(0);
    expect(f.calls.filter(call => call.phase === 'commit')).toHaveLength(1);
    await expect(m.reload).toHaveCount(1);
    await expect(m.reload).toBeDisabled();

    // Opening another movement tool must not offer a way to discard the
    // pending operation for this same verified budget activation.
    await m.section.getByRole('button', { name: 'Importar un extracto', exact: true }).press('Enter');
    const importConflict = m.section.getByRole('alert').filter({ hasText: 'No se restauraron los borradores anteriores.' });
    await expect(importConflict).toBeVisible();
    await expect(m.reload).toHaveCount(2);
    for (const action of await m.reload.all()) await expect(action).toBeDisabled();

    // A newer reading of B must supersede the earlier A conflict; returning
    // to A must restore the shared lock without displaying an old form.
    await chooseBudget(settings, b);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await expect(m.section.getByText('Confirmando el movimiento.', { exact: false })).toHaveCount(0);
    for (const action of await m.reload.all()) await expect(action).toBeEnabled();
    await chooseBudget(settings, a);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await expect(m.section.getByText('Confirmando el movimiento.', { exact: false })).toBeVisible();
    for (const action of await m.reload.all()) await expect(action).toBeDisabled();

    f.release.resolve();
    await expect(m.section.getByText('No se pudo confirmar si se guardó el movimiento.', { exact: false })).toBeVisible();
    await expect(m.form).toHaveCount(0);
    for (const action of await m.reload.all()) await expect(action).toBeDisabled();
    const discard = m.section.getByRole('button', { name: 'Descartar borrador tras revisar los movimientos' });
    await expect(discard).toBeVisible();
    await discard.press('Enter');
    await expect(discard).toHaveCount(0);
    await expect(m.reload).toHaveCount(2);
    for (const action of await m.reload.all()) await expect(action).toBeEnabled();
    await expect(m.form).toHaveCount(0);
    expect(f.calls).toEqual([{ phase: 'preview', key: a, context: initial }, { phase: 'commit', key: a, context: initial }]);
    expect((await (await request.get(fixture + '/__test__/state')).json()).commitCount).toBe(1);
  } finally { f.release.resolve(); await settings.close(); }
});

test('a later page return supersedes a previously captured budget response before restoring a manual draft', async ({ context, page }) => {
  const f = await budgets(context);
  const settings = await context.newPage();
  let hold: ReturnType<typeof f.holdNextBudgetRead> | undefined;
  try {
    await settings.goto('/settings');
    await page.goto('/movements');
    const m = await enterManual(page);
    await expect(m.concept).toHaveValue('Gasto sintético del presupuesto A');

    hold = f.holdNextBudgetRead(page);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await hold.entered.promise;
    await expect(m.form).toHaveCount(0);
    const previousReads = f.readsFor(page);
    await chooseBudget(settings, b);

    // Re-entering the page after the inter-tab switch must start a fresh read,
    // even if the earlier response for A has not reached the browser.
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await expect.poll(() => f.readsFor(page)).toBeGreaterThan(previousReads);
    await expect(m.section.getByRole('alert')).toContainText(/presupuesto activo cambió|presupuesto activo ha cambiado/u);
    hold.release.resolve();
    await expect(m.form).toHaveCount(0);
    await expect(m.section.getByText('Gasto sintético del presupuesto A', { exact: true })).toHaveCount(0);
    await expect(m.reload).toBeVisible();
    expect(f.switches).toEqual([b]);
    expect(f.calls).toEqual([]);
  } finally { hold?.release.resolve(); await settings.close(); }
});

test('a late import admission for A cannot expose its form after manual admission has observed B', async ({ context, page }) => {
  const f = await budgets(context);
  const settings = await context.newPage();
  let hold: ReturnType<typeof f.holdNextBudgetRead> | undefined;
  try {
    await settings.goto('/settings');
    await page.goto('/movements');
    await expect(page.locator('.transactions-table')).toBeVisible();
    const m = manual(page);
    const importPanel = m.section.locator('.import-panel');
    hold = f.holdNextBudgetRead(page);
    await m.section.getByRole('button', { name: 'Importar un extracto', exact: true }).press('Enter');
    await hold.entered.promise;
    await expect(m.section.getByText('Comprobando el presupuesto local…', { exact: true })).toBeVisible();
    await expect(importPanel).toBeHidden();

    await chooseBudget(settings, b);
    // Opening the manual form does not close the import tool. Its newer
    // budget observation must invalidate the outstanding A admission.
    await m.opener.press('Enter');
    const manualConflict = m.section.getByRole('alert').filter({ hasText: 'El formulario anterior no se puede recuperar en esta pantalla.' });
    await expect(manualConflict).toBeVisible();
    await expect(m.form).toHaveCount(0);
    hold.release.resolve();

    // Wait until the old sibling's admission is no longer checking before
    // asserting that its previously hidden form must not become visible.
    await expect(m.section.getByText('Comprobando el presupuesto local…', { exact: true })).toHaveCount(0);
    await expect(importPanel).toBeHidden();
    await expect(m.section.getByRole('button', { name: 'Recargar aplicación' }).first()).toBeVisible();
    expect(f.switches).toEqual([b]);
    expect(f.calls).toEqual([]);
  } finally { hold?.release.resolve(); await settings.close(); }
});

