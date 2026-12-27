import { expect, test, type Page } from '@playwright/test';

const fixture = process.env.PB_CATALOG_TEST_API ?? 'http://127.0.0.1:3000';
const reviewToken = '12345678-1234-4234-8234-123456789abc';
const context = 'c'.repeat(64);
const groupName = 'Proyectos ficticios';
type Action = 'create-group' | 'create-category' | 'rename-group' | 'rename-category';
type Body = { action: Action; name: string; expectedMovementContext: string; groupId?: string; id?: string; reviewToken?: string; confirmed?: boolean };
async function catalogFixture(page: Page, options: { uncertain?: boolean; wrongReceipt?: boolean; mismatchReadback?: boolean } = {}) {
  const groups = [{ id: 'synthetic-group', name: 'Gastos sintéticos', isIncome: false, hidden: false }, { id: 'synthetic-income-group', name: 'Ingresos', isIncome: true, hidden: false }, { id: 'archived-group', name: 'Grupo oculto', isIncome: false, hidden: true }];
  const categories = [{ id: 'synthetic-food', name: 'Alimentación sintética', groupId: 'synthetic-group', isIncome: false, hidden: false, groupHidden: false }, { id: 'synthetic-income', name: 'Sueldo', groupId: 'synthetic-income-group', isIncome: true, hidden: false, groupHidden: false }, { id: 'hidden-food', name: 'Histórico oculto', groupId: 'archived-group', isIncome: false, hidden: false, groupHidden: true }];
  const posts: { path: string; body: Body }[] = [];
  let reads = 0;
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.fallback() : route.abort());
  await page.route(url => /^\/api\/v1\/budgets\/\d{4}-\d{2}$/u.test(url.pathname), async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const month = new URL(route.request().url()).pathname.split('/').at(-1);
    const rows = categories.filter(item => !item.isIncome && !item.hidden && !item.groupHidden).map(category => ({ categoryId: category.id, categoryName: category.name, groupId: category.groupId, groupName: groups.find(group => group.id === category.groupId)?.name, isIncome: false, hidden: false, budgetedMinor: category.id === 'synthetic-food' ? 50000 : 0, spentMinor: 0, netSpentMinor: 0, netPercentUsed: category.id === 'synthetic-food' ? 0 : null, availableMinor: category.id === 'synthetic-food' ? 50000 : 0, percentUsed: null, carryover: false, state: category.id === 'synthetic-food' ? 'budgeted' : 'zero' }));
    return route.fulfill({ json: { data: { month, currency: 'EUR', totals: { totalBudgetedMinor: 50000, totalSpentMinor: 0, totalBalanceMinor: 50000, totalIncomeMinor: 0, incomeAvailableMinor: 0, toBudgetMinor: 0 }, presentation: { budgetMode: 'tracking', assignedMinor: 50000, netSpentMinor: 0 }, categories: rows, notes: [] } } });
  });
  await page.route(/\/api\/v1\/budget-alerts\?month=/, route => route.fulfill({ json: { data: {
    month: new URL(route.request().url()).searchParams.get('month'), currency: 'EUR', evaluatedAt: '2026-01-01T12:00:00Z', rules: [], alerts: [], warnings: [],
    categories: categories.filter(item => !item.isIncome && !item.hidden && !item.groupHidden).map(item => ({ categoryId: item.id, categoryName: item.name, budgetedMinor: 50000, spentMinor: 0, netSpentMinor: 0, netPercentUsed: 0, availableMinor: 50000, state: 'budgeted' })),
  } } }));
  await page.route('**/api/v1/categories/catalog', route => { reads++; return route.fulfill({ json: { data: { groups, categories } } }); });
  function details(body: Body) {
    const group = groups.find(g => g.id === (body.action === 'rename-group' ? body.id : body.groupId ?? categories.find(c => c.id === body.id)?.groupId));
    const category = categories.find(c => c.id === body.id);
    return { action: body.action, name: body.name, isIncome: group?.isIncome ?? false,
      ...(body.id ? { id: body.id, previousName: (body.action === 'rename-group' ? group : category)?.name } : {}),
      ...(body.action.endsWith('category') && group ? { groupId: group.id, groupName: group.name } : {}) };
  }
  await page.route('**/api/v1/categories/catalog/preview', route => {
    const body = route.request().postDataJSON() as Body; posts.push({ path: 'preview', body });
    return route.fulfill({ json: { data: { ...details(body), reviewToken } } });
  });
  await page.route('**/api/v1/categories/catalog/commit', route => {
    const body = route.request().postDataJSON() as Body; posts.push({ path: 'commit', body });
    const result = details(body); const id = body.id ?? 'new-' + body.action;
    if (body.action === 'create-group') groups.push({ id, name: body.name, isIncome: false, hidden: false });
    if (body.action === 'create-category') categories.push({ id, name: body.name, groupId: body.groupId!, isIncome: result.isIncome, hidden: false, groupHidden: false });
    if (body.action === 'rename-group') groups.find(g => g.id === id)!.name = body.name;
    if (body.action === 'rename-category') categories.find(c => c.id === id)!.name = body.name;
    if (options.mismatchReadback) groups.find(g => g.id === id)!.hidden = true;
    return route.fulfill(options.uncertain ? { status: 502, json: { error: { code: 'CATEGORY_MUTATION_UNCERTAIN' } } } : { status: body.id ? 200 : 201, json: { data: { ...result, id, ...(options.wrongReceipt ? { isIncome: !result.isIncome } : {}) } } });
  });
  return { posts, reads: () => reads };
}
const open = async (page: Page) => { await page.goto('/budgets'); await page.getByRole('button', { name: 'Gestionar categorías' }).press('Enter'); return page.getByRole('region', { name: 'Catálogo de categorías' }); };
for (const [width, theme] of [[320, 'dark'], [320, 'light'], [768, 'dark'], [768, 'light'], [1280, 'dark'], [1280, 'light']] as const) {
  test(`create group reviews then confirms explicitly at ${width} ${theme}`, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset');
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const fixtureData = await catalogFixture(page);
    const section = await open(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await section.getByLabel('Qué quieres hacer').selectOption('create-group');
    await section.getByLabel('Nombre', { exact: true }).fill(groupName);
    await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
    await expect(section.getByRole('heading', { name: 'Revisar cambio' })).toBeFocused();
    const confirm = section.getByRole('button', { name: 'Confirmar y guardar' });
    expect((await confirm.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect(fixtureData.posts).toEqual([{ path: 'preview', body: { action: 'create-group', name: groupName, expectedMovementContext: context } }]);
    await section.getByRole('button', { name: 'Confirmar y guardar' }).press('Enter');
    await expect(section.getByText('Grupo creado: ' + groupName)).toBeFocused();
    await expect(section.getByText('Catálogo comprobado.')).toBeVisible();
    expect(fixtureData.posts).toEqual([{ path: 'preview', body: { action: 'create-group', name: groupName, expectedMovementContext: context } }, { path: 'commit', body: { action: 'create-group', name: groupName, expectedMovementContext: context, reviewToken, confirmed: true } }]);
    expect(fixtureData.reads()).toBeGreaterThan(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('category create requires an explicit visible group and keeps allocation draft', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await catalogFixture(page);
  await page.goto('/budgets');
  await page.getByRole('button', { name: /Editar asignación de Alimentación/ }).press('Enter');
  const amount = page.getByLabel('Nueva asignación para Alimentación sintética'); await amount.fill('451,90');
  await page.getByRole('button', { name: 'Gestionar categorías' }).press('Enter');
  const section = page.getByRole('region', { name: 'Catálogo de categorías' });
  await section.getByLabel('Qué quieres hacer').selectOption('create-category');
  const group = section.getByRole('combobox', { name: 'Grupo', exact: true }); await expect(group).toHaveValue('');
  await expect(group.locator('option[value="archived-group"]')).toHaveCount(0);
  await group.selectOption('synthetic-group');
  await section.getByLabel('Nombre', { exact: true }).fill('Material ficticio');
  await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await section.getByRole('button', { name: 'Confirmar y guardar' }).press('Enter');
  await expect(section.getByText('Categoría creada: Material ficticio')).toBeVisible();
  await expect(section.getByText('Catálogo comprobado.')).toBeVisible();
  await expect(page.getByRole('row', { name: /Material ficticio/ })).toBeVisible();
  await expect(amount).toHaveValue('451,90');
  expect(data.posts.map(p => p.body)).toEqual([{ action: 'create-category', name: 'Material ficticio', groupId: 'synthetic-group', expectedMovementContext: context }, { action: 'create-category', name: 'Material ficticio', groupId: 'synthetic-group', expectedMovementContext: context, confirmed: true, reviewToken }]);
});

test('rename preserves id and has explicit history warning', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await catalogFixture(page);
  const section = await open(page); await section.getByLabel('Qué quieres hacer').selectOption('rename-category');
  const target = section.getByRole('combobox', { name: 'Categoría', exact: true }); await expect(target.locator('option[value="hidden-food"]')).toHaveCount(0);
  await target.selectOption('synthetic-food'); await section.getByLabel('Nombre', { exact: true }).fill('Compra ficticia');
  await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByText(/El nuevo nombre también aparecerá/)).toBeVisible();
  await section.getByRole('button', { name: 'Confirmar y guardar' }).press('Enter');
  await expect(section.getByText('Categoría renombrada: Compra ficticia')).toBeVisible();
  expect(data.posts[1]?.body.id).toBe('synthetic-food');
});

for (const scenario of ['uncertain', 'wrongReceipt', 'mismatchReadback'] as const) {
  test(`catalog mutation recovery does not repeat commit: ${scenario}`, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset'); const data = await catalogFixture(page, { [scenario]: true });
    const section = await open(page); await section.getByLabel('Qué quieres hacer').selectOption('create-group');
    await section.getByLabel('Nombre', { exact: true }).fill(groupName);
    await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter'); await section.getByRole('button', { name: 'Confirmar y guardar' }).press('Enter');
    await expect(section.getByText(/No se ha podido comprobar el cambio/)).toBeVisible();
    await expect(section.getByRole('button', { name: 'Confirmar y guardar' })).toHaveCount(0);
    await section.getByRole('button', { name: 'Comprobar catálogo' }).press('Enter');
    await expect(section.getByText(/sin repetir/)).toBeVisible();
    expect(data.posts).toHaveLength(2);
  });
}

test('changed active budget blocks reviewed mutation', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await catalogFixture(page);
  const section = await open(page); await section.getByLabel('Qué quieres hacer').selectOption('create-group'); await section.getByLabel('Nombre', { exact: true }).fill(groupName);
  await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByRole('heading', { name: 'Revisar cambio' })).toBeVisible();
  await page.route('**/api/v1/budgets', route => route.fulfill({ json: { data: [{ key: 'b'.repeat(64), active: true }], movementContext: 'd'.repeat(64) } }));
  await section.getByRole('button', { name: 'Confirmar y guardar' }).press('Enter');
  await expect(section.getByText(/No se ha enviado el cambio/)).toBeVisible();
  expect(data.posts).toHaveLength(1);
  await expect(section.getByLabel('Nombre', { exact: true })).toHaveValue(groupName);
});


test('duplicate hidden category is rejected and editing invalidates a reviewed change', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await catalogFixture(page);
  const section = await open(page); await section.getByLabel('Qué quieres hacer').selectOption('create-category');
  await section.getByRole('combobox', { name: 'Grupo', exact: true }).selectOption('synthetic-group');
  const name = section.getByLabel('Nombre', { exact: true }); await name.fill('Nombre\t');
  await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByText(/escribe un nombre válido/)).toBeVisible(); expect(data.posts).toHaveLength(0);
  await name.fill('  HISTÓRICO  OCULTO ');
  await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByText(/Ya existe ese nombre/)).toBeVisible(); expect(data.posts).toHaveLength(0);
  await name.fill('Objetivo ficticio'); await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByRole('heading', { name: 'Revisar cambio' })).toBeVisible();
  await name.fill('Otro nombre'); await expect(section.getByRole('button', { name: 'Confirmar y guardar' })).toHaveCount(0);
  expect(data.posts).toHaveLength(1);
});

test('group rename preserves id and previous name in review', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await catalogFixture(page);
  const section = await open(page); await section.getByLabel('Qué quieres hacer').selectOption('rename-group');
  await section.getByRole('combobox', { name: 'Grupo', exact: true }).selectOption('synthetic-group');
  await section.getByLabel('Nombre', { exact: true }).fill('Gastos revisados');
  await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByRole('heading', { name: 'Revisar cambio' })).toBeVisible();
  await expect(section.getByText('Nombre anterior', { exact: true })).toBeVisible();
  await section.getByRole('button', { name: 'Confirmar y guardar' }).press('Enter');
  await expect(section.getByText('Grupo renombrado: Gastos revisados')).toBeVisible();
  expect(data.posts[1]?.body.id).toBe('synthetic-group');
});

test('import links to catalog before choosing a file, never silently drops a selected CSV', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await catalogFixture(page);
  await page.goto('/movements'); await page.getByRole('button', { name: 'Importar un extracto' }).press('Enter');
  const link = page.getByRole('link', { name: 'Gestiona las categorías en Presupuestos' });
  await expect(link).toHaveAttribute('href', '/budgets#category-catalog');
  await page.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({ name: 'ficticio.csv', mimeType: 'text/csv', buffer: Buffer.from('Fecha;Concepto;Importe\n2026-01-01;Ficticio;-10,00') });
  await expect(page.getByText(/Archivo cargado:/)).toBeVisible();
  await expect(link).toHaveCount(0); await expect(page.getByText(/volver a seleccionar el archivo al regresar/)).toBeVisible();
  await page.goto('/movements'); await page.getByRole('button', { name: 'Importar un extracto' }).press('Enter');
  await link.click(); await expect(page.getByRole('region', { name: 'Catálogo de categorías' }).getByLabel('Qué quieres hacer')).toBeVisible();
  expect(data.posts).toHaveLength(0);
});


test('parent catalog refresh makes new category available to movement entry without auto-selection', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await catalogFixture(page);
  const section = await open(page); await section.getByLabel('Qué quieres hacer').selectOption('create-category');
  await section.getByRole('combobox', { name: 'Grupo', exact: true }).selectOption('synthetic-group');
  await section.getByLabel('Nombre', { exact: true }).fill('Categoría nueva ficticia');
  await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter');
  await expect(section.getByRole('heading', { name: 'Revisar cambio' })).toBeVisible();
  await section.getByRole('button', { name: 'Confirmar y guardar' }).press('Enter');
  await expect(section.getByText('Catálogo comprobado.')).toBeVisible();
  await page.getByRole('link', { name: 'Movimientos', exact: true }).click();
  await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
  const category = page.getByRole('combobox', { name: 'Categoría', exact: true });
  await expect(category).toHaveValue('');
  await expect(category.locator('option[value="new-create-category"]')).toHaveText('Categoría nueva ficticia');
  expect(data.posts).toHaveLength(2);
});

test('catalog refresh retains unsaved alert rule and its current draft', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset'); const data = await catalogFixture(page);
  await page.goto('/budgets');
  const alertPanel = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Alertas presupuestarias locales' }) });
  const input = alertPanel.getByLabel('Umbral (%)'); await input.fill('91');
  const currentCount = await alertPanel.getByRole('heading', { name: /Reglas configuradas/ }).textContent();
  await alertPanel.getByRole('button', { name: 'Añadir regla' }).press('Enter');
  await expect(alertPanel.getByRole('heading', { name: /Reglas configuradas/ })).not.toHaveText(currentCount ?? '');
  const draftCount = await alertPanel.getByRole('heading', { name: /Reglas configuradas/ }).textContent();
  await input.fill('92');
  await page.getByRole('button', { name: 'Gestionar categorías' }).press('Enter');
  const section = page.getByRole('region', { name: 'Catálogo de categorías' });
  await section.getByLabel('Qué quieres hacer').selectOption('create-group'); await section.getByLabel('Nombre', { exact: true }).fill(groupName);
  await section.getByRole('button', { name: 'Revisar cambio' }).press('Enter'); await expect(section.getByRole('heading', { name: 'Revisar cambio' })).toBeVisible();
  await section.getByRole('button', { name: 'Confirmar y guardar' }).press('Enter'); await expect(section.getByText('Catálogo comprobado.')).toBeVisible();
  await expect(alertPanel.getByRole('button', { name: 'Guardar reglas' })).toBeEnabled();
  await expect(alertPanel.getByRole('heading', { name: /Reglas configuradas/ })).toHaveText(draftCount ?? '');
  await expect(input).toHaveValue('92'); expect(data.posts).toHaveLength(2);
});

for (const initialRead of ['failed', 'held'] as const) {
  test(`catalog refresh after a ${initialRead} initial alert read restores the saved rules`, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset');
    await catalogFixture(page);
    const savedRule = { id: 'existing-alert', categoryId: 'synthetic-food', metric: 'percent_used', threshold: 73, enabled: true };
    const writes: unknown[] = [];
    let reads = 0;
    let releaseFirst!: () => void;
    const firstRead = new Promise<void>(resolve => { releaseFirst = resolve; });
    await page.route(/\/api\/v1\/budget-alerts\?month=/, async route => {
      reads++;
      if (reads === 1) {
        if (initialRead === 'held') await firstRead;
        await route.fulfill({ status: 503, json: { error: { message: 'No se pudieron consultar los avisos.' } } }).catch(() => undefined);
        return;
      }
      return route.fulfill({ json: { data: {
        month: new URL(route.request().url()).searchParams.get('month'), currency: 'EUR', evaluatedAt: '2026-01-01T12:00:00Z',
        rules: [savedRule], alerts: [], warnings: [], categories: [{ categoryId: 'synthetic-food', categoryName: 'Alimentación sintética', budgetedMinor: 50000, spentMinor: 0, netSpentMinor: 0, netPercentUsed: 0, availableMinor: 50000, state: 'budgeted' }],
      } } });
    });
    await page.route('**/api/v1/budget-alerts/rules', route => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { data: [savedRule] } });
    });
    try {
      await page.goto('/budgets');
      const alertPanel = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Alertas presupuestarias locales' }) });
      if (initialRead === 'failed') await expect(alertPanel.getByText('No se pudieron consultar los avisos.')).toBeVisible();
      else await expect.poll(() => reads).toBe(1);
      await page.getByRole('button', { name: 'Gestionar categorías' }).press('Enter');
      const section = page.getByRole('region', { name: 'Catálogo de categorías' });
      await section.getByRole('button', { name: 'Actualizar catálogo' }).press('Enter');
      await expect(alertPanel.getByRole('heading', { name: 'Reglas configuradas (1)' })).toBeVisible();
      await expect(alertPanel.getByText(/73 %/)).toBeVisible();
      releaseFirst();
      expect(writes).toEqual([]);
      await alertPanel.getByRole('button', { name: 'Guardar reglas' }).press('Enter');
      await expect.poll(() => writes).toEqual([{ rules: [savedRule] }]);
    } finally { releaseFirst(); }
  });
}
