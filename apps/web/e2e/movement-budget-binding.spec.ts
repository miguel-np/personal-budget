import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const a = 'a'.repeat(64), b = 'b'.repeat(64);
const initial = 'c'.repeat(64), other = 'd'.repeat(64), returned = 'e'.repeat(64);
type Kind = 'import' | 'transfers';
type MovementCall = { kind: Kind; phase: 'preview' | 'commit'; context: unknown };
const budgetChanged = {
  error: {
    code: 'MOVEMENT_CONTEXT_CHANGED',
    message: 'El presupuesto activo ha cambiado o no se puede comprobar. No se ha escrito ningún movimiento con esta solicitud. Recarga la aplicación y revisa el presupuesto antes de previsualizar de nuevo.',
  },
};

test.beforeEach(async ({ request, page }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
  await page.setViewportSize({ width: 320, height: 800 });
});

async function budgets(context: BrowserContext, page: Page, initialContext: unknown = initial) {
  let key = a;
  let movementContext = initialContext === 'missing' ? undefined : initialContext;
  let reads = 0;
  let recovered = false;
  const calls: MovementCall[] = [];
  const switches: string[] = [];
  const available = [{ key: a, name: 'Presupuesto habitual' }, { key: b, name: 'Presupuesto alternativo' }];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/v1/budgets' && request.method() === 'GET') reads++;
  });
  await context.route('**/api/v1/budgets', route => route.fulfill({ json: {
    data: available.map(item => ({ ...item, active: item.key === key })),
    ...(movementContext === undefined ? {} : { movementContext }),
  } }));
  await context.route('**/api/v1/budgets/active', route => {
    const next = route.request().postDataJSON().key as string;
    const selected = available.find(item => item.key === next);
    if (!selected) return route.fulfill({ status: 400, json: { error: { code: 'INVALID_BUDGET_SELECTION' } } });
    if (next !== key) {
      key = next;
      recovered ||= next === b;
      movementContext = key === b ? other : recovered ? returned : initial;
    }
    switches.push(key);
    return route.fulfill({ json: { data: { ...selected, active: true } } });
  });
  await context.route(/\/api\/v1\/(?:import|transfers)\/(?:preview|commit)$/u, route => {
    const [, , , kind, phase] = new URL(route.request().url()).pathname.split('/');
    const expected = route.request().postDataJSON().expectedMovementContext;
    calls.push({ kind: kind as Kind, phase: phase as MovementCall['phase'], context: expected });
    // Model the additive server contract; omitted fields retain legacy behavior.
    if (expected !== undefined && expected !== movementContext) return route.fulfill({ status: 409, json: budgetChanged });
    return route.continue();
  });
  return { calls, switches, reads: () => reads, restoreValidContext: () => { movementContext = initial; } };
}

async function begin(page: Page, kind: Kind) {
  const transfer = kind === 'transfers';
  const opener = page.getByRole('button', { name: transfer ? 'Registrar un traspaso' : 'Importar un extracto' });
  await opener.press('Enter');
  const panel = transfer
    ? page.locator('form.tool-panel').filter({ has: page.getByRole('heading', { name: 'Traspaso entre cuentas' }) })
    : page.locator('.import-panel');
  await expect(panel).toBeVisible();
  if (transfer) {
    await panel.getByLabel('Cuenta de origen').selectOption('synthetic-account-1');
    await panel.getByLabel('Cuenta de destino').selectOption('synthetic-account-transfer-eur');
    await panel.getByLabel(/Importe positivo/).fill('25,50');
    await panel.getByLabel('Notas (opcional)', { exact: true }).fill('Traspaso sintético de A');
  } else {
    await panel.getByLabel('Archivo CSV u OFX').setInputFiles({
      name: 'extracto-presupuesto-a-sintetico.csv', mimeType: 'text/csv',
      buffer: Buffer.from('date;description;amount\n2026-10-12;Extracto sintético de A;12,50\n'),
    });
    await panel.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
    await panel.getByLabel('Formato de fecha').selectOption('iso');
    await panel.getByLabel('Separador decimal').selectOption(',');
  }
  return {
    panel,
    preview: panel.getByRole('button', { name: transfer ? 'Previsualizar transferencia' : 'Validar y previsualizar' }),
    confirm: panel.getByRole('button', { name: transfer ? 'Confirmar transferencia' : 'Confirmar importación (1)' }),
  };
}

async function chooseBudget(settings: Page, key: string): Promise<void> {
  const panel = settings.getByRole('article', { name: 'Presupuesto local activo' });
  await panel.getByRole('combobox', { name: 'Presupuesto disponible' }).selectOption(key);
  await panel.getByRole('button', { name: 'Cambiar presupuesto activo' }).press('Enter');
  await expect(panel.getByText('Activo:', { exact: false })).toContainText(key === a ? 'Presupuesto habitual' : 'Presupuesto alternativo');
}

for (const kind of ['transfers', 'import'] as const) {
  test('keeps the original ' + kind + ' context in both explicit requests without another budget query', async ({ context, page, request }) => {
    await page.emulateMedia({ colorScheme: kind === 'transfers' ? 'dark' : 'light', reducedMotion: 'reduce' });
    const f = await budgets(context, page);
    await page.goto('/movements');
    await expect(page.locator('.transactions-table')).toBeVisible();
    const before = f.reads();
    const form = await begin(page, kind);
    expect(f.reads()).toBe(before + 1);
    await form.preview.press('Enter');
    await expect(form.confirm).toBeEnabled();
    expect.soft(f.calls).toEqual([{ kind, phase: 'preview', context: initial }]);
    expect(f.reads()).toBe(before + 1);
    await form.confirm.press('Enter');
    const result = await (await request.get(fixture + '/__test__/state')).json();
    await expect.poll(async () => {
      const current = await (await request.get(fixture + '/__test__/state')).json();
      return kind === 'transfers' ? current.transferCommitCount : current.commitCount;
    }).toBe(1);
    expect(result.transferPreviewCount + result.importPreviewCount).toBe(1);
    expect(f.calls).toEqual([{ kind, phase: 'preview', context: initial }, { kind, phase: 'commit', context: initial }]);
  });

  for (const roundtrip of [false, true]) {
    test('a ' + kind + ' review cannot commit after another tab changes budget' + (roundtrip ? ' and returns' : ''), async ({ context, page, request }) => {
      await page.emulateMedia({ colorScheme: roundtrip ? 'light' : 'dark', reducedMotion: 'reduce' });
      const f = await budgets(context, page);
      await page.goto('/movements');
      const form = await begin(page, kind);
      await form.preview.press('Enter');
      await expect(form.confirm).toBeEnabled();
      expect.soft(f.calls).toEqual([{ kind, phase: 'preview', context: initial }]);
      const reads = f.reads();
      const settings = await context.newPage();
      try {
        await settings.goto('/settings');
        await chooseBudget(settings, b);
        if (roundtrip) await chooseBudget(settings, a);
        await page.bringToFront();
        expect(f.switches).toEqual(roundtrip ? [b, a] : [b]);
        await expect(form.confirm).toBeEnabled();
        const response = page.waitForResponse(item => new URL(item.url()).pathname === '/api/v1/' + kind + '/commit');
        await form.confirm.press('Enter');
        const status = (await response).status();
        expect.soft(status).toBe(409);
        const state = await (await request.get(fixture + '/__test__/state')).json();
        expect.soft(state.transferCommitCount + state.commitCount).toBe(0);
        expect.soft(f.calls).toEqual([{ kind, phase: 'preview', context: initial }, { kind, phase: 'commit', context: initial }]);
        if (status !== 409) return; // the original UI's missing token is the expected RED
        const tools = page.getByRole('region', { name: 'Registro e importación de movimientos' });
        const reload = tools.getByRole('button', { name: 'Recargar aplicación' });
        await expect(tools.getByRole('alert')).toContainText(/presupuesto activo ha cambiado|presupuesto activo cambió/u);
        await expect(reload).toBeVisible();
        await expect(reload).toBeFocused();
        await expect(form.confirm).toHaveCount(0);
        expect(f.reads()).toBe(reads);
        // No retry, re-preview, or silent replacement with the latest token.
        expect(f.calls).toHaveLength(2);
        await reload.press('Enter');
        await expect(reload).toHaveCount(0);
        await expect(page.getByRole('heading', { level: 1, name: 'Movimientos' })).toBeVisible();
        await expect(page.getByRole('button', { name: kind === 'transfers' ? 'Registrar un traspaso' : 'Importar un extracto' })).toBeEnabled();
        expect(f.calls).toHaveLength(2);
      } finally { await settings.close(); }
    });
  }
}

for (const invalid of ['missing', 'malformed'] as const) {
  test('a valid budget key alone cannot admit transfer or import with ' + invalid + ' context', async ({ context, page }) => {
    const f = await budgets(context, page, invalid === 'missing' ? 'missing' : 'not-a-context');
    await page.goto('/movements');
    const tools = page.getByRole('region', { name: 'Registro e importación de movimientos' });
    await expect(tools.getByRole('button', { name: 'Registrar un traspaso' })).toBeVisible();
    const readCount = f.reads();
    await tools.getByRole('button', { name: 'Registrar un traspaso' }).press('Enter');
    await expect(tools.getByRole('alert')).toContainText('No se pudo comprobar el presupuesto');
    await expect(tools.getByRole('heading', { name: 'Traspaso entre cuentas' })).toHaveCount(0);
    await expect(tools.getByRole('heading', { name: 'CSV / OFX con previsualización y conciliación' })).toHaveCount(0);
    const reload = tools.getByRole('button', { name: 'Recargar aplicación' });
    await expect(reload).toBeFocused();
    expect(f.reads()).toBe(readCount + 1);
    expect(f.calls).toEqual([]);
    f.restoreValidContext();
    await reload.press('Enter');
    await expect(reload).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Importar un extracto' })).toBeEnabled();
    expect(f.calls).toEqual([]);
  });
}

test('returning to the same budget key does not silently replace the context during a new history read', async ({ context, page }) => {
  const f = await budgets(context, page);
  await page.goto('/movements');
  const form = await begin(page, 'transfers');
  await form.preview.press('Enter');
  await expect(form.confirm).toBeEnabled();
  const settings = await context.newPage();
  try {
    await settings.goto('/settings');
    await chooseBudget(settings, b);
    await chooseBudget(settings, a);
    await page.bringToFront();
    const reads = f.reads();
    const search = page.getByRole('searchbox', { name: 'Buscar' });
    await search.fill('super');
    await expect(page.locator('.transactions-table').getByText('Supermercado sintético', { exact: true })).toBeVisible();
    const tools = page.getByRole('region', { name: 'Registro e importación de movimientos' });
    await expect(tools.getByRole('alert')).toContainText(/presupuesto activo ha cambiado|presupuesto activo cambió/u);
    await expect(tools.getByRole('button', { name: 'Recargar aplicación' })).toBeVisible();
    await expect(search).toBeFocused(); // a background read must not steal it
    await expect(form.panel).toHaveCount(0);
    expect(f.reads()).toBe(reads + 1);
    expect(f.calls).toEqual([{ kind: 'transfers', phase: 'preview', context: initial }]);
  } finally { await settings.close(); }
});

test('a later first opening or remount never adopts a different budget over the original screen', async ({ context, page }) => {
  const f = await budgets(context, page);
  await page.goto('/movements');
  await expect(page.locator('.transactions-table')).toBeVisible();
  const bootReads = f.reads();
  const settings = await context.newPage();
  try {
    await settings.goto('/settings');
    await chooseBudget(settings, b);
    await page.bringToFront();
    const tools = page.getByRole('region', { name: 'Registro e importación de movimientos' });
    const opener = tools.getByRole('button', { name: 'Registrar un traspaso' });
    await opener.press('Enter');
    await expect(tools.getByRole('alert')).toContainText(/presupuesto activo ha cambiado|presupuesto activo cambió/u);
    await expect(tools.getByRole('heading', { name: 'Traspaso entre cuentas' })).toHaveCount(0);
    expect(f.reads()).toBe(bootReads + 1);
    expect(f.calls).toEqual([]);

    // A non-search filter replaces the tools component, but not the original
    // budget snapshot of this already displayed application.
    const section = page.getByRole('region', { name: 'Transacciones' });
    await section.locator('.movement-filter-details > summary').click();
    const response = page.waitForResponse(item => {
      const url = new URL(item.url());
      return url.pathname === '/api/v1/transactions' && url.searchParams.get('accountId') === 'synthetic-account-1';
    });
    await section.getByRole('group', { name: 'Filtros de esta lista' }).getByRole('combobox', { name: 'Cuenta', exact: true })
      .selectOption('synthetic-account-1');
    expect((await response).ok()).toBe(true);
    await expect(section.locator('.transactions-table')).toBeVisible();
    const importButton = tools.getByRole('button', { name: 'Importar un extracto' });
    await expect(importButton).toBeVisible();
    if (await importButton.isEnabled()) await importButton.press('Enter');
    await expect(tools.getByRole('alert')).toContainText(/presupuesto activo ha cambiado|presupuesto activo cambió/u);
    await expect(tools.getByRole('button', { name: 'Recargar aplicación' })).toBeVisible();
    await expect(tools.getByRole('heading', { name: 'CSV / OFX con previsualización y conciliación' })).toHaveCount(0);
    expect(f.calls).toEqual([]);
  } finally { await settings.close(); }
});
