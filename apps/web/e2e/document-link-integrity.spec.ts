import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const aContext = 'a'.repeat(64);
const bContext = 'b'.repeat(64);
const first = { transactionId: 'original', accountId: 'synthetic-account-1', transactionDate: '2026-12-01' };
const concurrent = { transactionId: 'concurrent', accountId: first.accountId, transactionDate: '2026-12-02' };
const chosen = { transactionId: 'chosen', accountId: first.accountId, transactionDate: '2026-12-05' };
const candidate = { id: chosen.transactionId, account: chosen.accountId, date: chosen.transactionDate, amount: -12550,
  currencyCode: 'EUR', payee_name: 'Comercio para confirmar' };
const receipt = {
  id: 'doc-1', fileName: 'recibo.pdf', displayName: 'Justificante sintético', mediaType: 'application/pdf',
  sizeBytes: 1200, tags: [], classification: 'receipt', reviewStatus: 'pending', addedAt: '2026-12-01',
};
const results = {
  data: [candidate], pagination: { total: 1, limit: 20, offset: 0 },
  accountScope: { mode: 'all', accountIds: [first.accountId] },
};

test.beforeEach(async ({ request, page }) => {
  await request.post(fixture + '/__test__/reset');
  await page.setViewportSize({ width: 320, height: 900 });
});

async function openPicker(page: Page) {
  await page.goto('/patrimony');
  const card = page.locator('.local-document-card').filter({ has: page.getByRole('heading', { name: receipt.displayName }) });
  await card.getByText('Vincular a un movimiento', { exact: true }).press('Enter');
  return { card, picker: card.getByRole('region', { name: 'Buscar un movimiento' }) };
}

async function prepareSearch(picker: ReturnType<Page['getByRole']>) {
  await picker.getByRole('combobox', { name: 'Cuenta', exact: true }).selectOption(first.accountId);
  await picker.getByLabel('Mes del movimiento').fill('2026-12');
  await picker.getByLabel('Concepto o descripción').fill('Comercio');
  await picker.getByRole('button', { name: 'Buscar movimientos' }).press('Enter');
}

for (const context of [undefined, 'malformed']) {
  test('links stay blocked without a valid document snapshot context: ' + String(context), async ({ page }) => {
    const requests: string[] = [];
    await page.route('**/api/v1/documents?includeArchived=true', route => route.fulfill({ json: {
      data: [{ ...receipt, links: [first] }], ...(context === undefined ? {} : { linkContext: context }),
    } }));
    await page.route('**/api/v1/transactions?*', route => { requests.push(route.request().url()); return route.abort(); });
    await page.route('**/api/v1/documents/doc-1/links', route => { requests.push(route.request().url()); return route.abort(); });
    const { card, picker } = await openPicker(page);
    await expect(card).toContainText('1 movimiento(s) vinculado(s)');
    await expect(card.getByRole('link', { name: 'Descargar ' + receipt.displayName })).toBeVisible();
    await expect(picker.getByRole('combobox', { name: 'Cuenta', exact: true })).toBeDisabled();
    await expect(picker.getByRole('button', { name: 'Buscar movimientos' })).toBeDisabled();
    await card.getByText('Opciones avanzadas', { exact: true }).press('Enter');
    await expect(card.getByLabel('ID del movimiento')).toBeDisabled();
    await expect(card.getByRole('button', { name: 'Guardar vínculo manual' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Recargar aplicación' })).toBeVisible();
    expect(requests).toEqual([]);
  });
}

for (const phase of ['search', 'save'] as const) {
  test('active-budget conflict requires explicit application reload from ' + phase, async ({ page }) => {
    let context = aContext;
    let reads = 0;
    const searches: Array<string | null> = [];
    const writes: unknown[] = [];
    await page.route('**/api/v1/documents?includeArchived=true', route => {
      reads++;
      return route.fulfill({ json: { data: [{ ...receipt, links: [first] }], linkContext: context } });
    });
    const conflict = { status: 409, json: { error: { code: 'DOCUMENT_LINK_CONTEXT_CHANGED',
      message: 'El presupuesto activo ha cambiado.' } } };
    await page.route('**/api/v1/transactions?*', route => {
      searches.push(new URL(route.request().url()).searchParams.get('expectedLinkContext'));
      return route.fulfill(phase === 'search' ? conflict : { json: results });
    });
    await page.route('**/api/v1/documents/doc-1/links', route => {
      writes.push(route.request().postDataJSON());
      return route.fulfill(conflict);
    });
    const { card, picker } = await openPicker(page);
    await prepareSearch(picker);
    const choice = picker.getByRole('button', { name: /Comercio para confirmar/ });
    if (phase === 'save') {
      await choice.press('Enter');
      await picker.getByRole('button', { name: 'Guardar vínculo', exact: true }).press('Enter');
    }
    await expect(page.getByRole('alert').filter({ hasText: /presupuesto activo ha cambiado/i })).toBeVisible();
    const reload = page.getByRole('button', { name: 'Recargar aplicación' });
    await expect(reload).toBeVisible();
    await expect(picker.getByRole('combobox', { name: 'Cuenta', exact: true })).toBeDisabled();
    await expect(choice).toHaveCount(0);
    await card.getByText('Opciones avanzadas', { exact: true }).press('Enter');
    await expect(card.getByLabel('ID del movimiento')).toBeDisabled();
    await expect(card.getByRole('button', { name: 'Guardar vínculo manual' })).toBeDisabled();
    expect(searches).toEqual([aContext]);
    expect(writes).toEqual(phase === 'save' ? [{ expectedLinkContext: aContext, expectedLinks: [first], links: [first, chosen] }] : []);
    expect(reads).toBe(1);
    context = bContext;
    await Promise.all([page.waitForNavigation(), reload.press('Enter')]);
    await expect(page.getByRole('heading', { name: receipt.displayName })).toBeVisible();
    expect(reads).toBe(2);
    expect(searches).toEqual([aContext]);
    expect(writes).toHaveLength(phase === 'save' ? 1 : 0);
  });
}

test('link-list conflict requires refreshing and selecting again before preserving both links', async ({ page }) => {
  let links = [first];
  let reads = 0;
  let conflict = true;
  const searches: Array<string | null> = [];
  const writes: unknown[] = [];
  await page.route('**/api/v1/documents?includeArchived=true', route => {
    reads++;
    return route.fulfill({ json: { data: [{ ...receipt, links }], linkContext: aContext } });
  });
  await page.route('**/api/v1/transactions?*', route => {
    searches.push(new URL(route.request().url()).searchParams.get('expectedLinkContext'));
    return route.fulfill({ json: results });
  });
  await page.route('**/api/v1/documents/doc-1/links', route => {
    writes.push(route.request().postDataJSON());
    if (conflict) {
      conflict = false;
      links = [first, concurrent];
      return route.fulfill({ status: 409, json: { error: { code: 'DOCUMENT_LINKS_CHANGED',
        message: 'Los vínculos de este justificante han cambiado.' } } });
    }
    links = [...links, chosen];
    return route.fulfill({ json: { data: { ...receipt, links } } });
  });
  const { card, picker } = await openPicker(page);
  await prepareSearch(picker);
  const choice = picker.getByRole('button', { name: /Comercio para confirmar/ });
  const save = picker.getByRole('button', { name: 'Guardar vínculo', exact: true });
  await choice.press('Enter');
  await save.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: /vínculos.*han cambiado/i })).toBeVisible();
  await expect(choice).toHaveCount(0);
  await expect(save).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Recargar aplicación' })).toHaveCount(0);
  expect(reads).toBe(1);
  expect(writes).toEqual([{ expectedLinkContext: aContext, expectedLinks: [first], links: [first, chosen] }]);
  await page.getByRole('button', { name: 'Actualizar vínculos' }).press('Enter');
  await expect(card).toContainText('2 movimiento(s) vinculado(s)');
  await expect(save).toBeDisabled();
  expect(reads).toBe(2);
  expect(writes).toHaveLength(1);
  await prepareSearch(picker);
  await choice.press('Enter');
  await save.press('Enter');
  await expect(card).toContainText('3 movimiento(s) vinculado(s)');
  expect(writes).toEqual([
    { expectedLinkContext: aContext, expectedLinks: [first], links: [first, chosen] },
    { expectedLinkContext: aContext, expectedLinks: [first, concurrent], links: [first, concurrent, chosen] },
  ]);
  expect(searches).toEqual([aContext, aContext]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a link-list refresh never adopts another budget into the existing form', async ({ page }) => {
  let context = aContext;
  let links = [first];
  const writes: unknown[] = [];
  await page.route('**/api/v1/documents?includeArchived=true', route => route.fulfill({ json: {
    data: [{ ...receipt, links }], linkContext: context,
  } }));
  await page.route('**/api/v1/documents/doc-1/links', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: { code: 'DOCUMENT_LINKS_CHANGED',
      message: 'Los vínculos de este justificante han cambiado.' } } });
  });
  const { card, picker } = await openPicker(page);
  await card.getByText('Opciones avanzadas', { exact: true }).press('Enter');
  await card.getByLabel('ID del movimiento').fill(chosen.transactionId);
  await card.getByLabel('Cuenta del vínculo manual').selectOption(chosen.accountId);
  await card.getByLabel('Fecha', { exact: true }).fill(chosen.transactionDate);
  const manual = card.getByRole('button', { name: 'Guardar vínculo manual' });
  await manual.press('Enter');
  await expect(page.getByRole('button', { name: 'Actualizar vínculos' })).toBeVisible();
  await expect(card.getByLabel('ID del movimiento')).toHaveValue(chosen.transactionId);
  await expect(manual).toBeDisabled();
  context = bContext;
  links = [first, concurrent];
  await page.getByRole('button', { name: 'Actualizar vínculos' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Recargar aplicación' })).toBeVisible();
  await expect(card).toContainText('1 movimiento(s) vinculado(s)');
  await expect(picker.getByRole('combobox', { name: 'Cuenta', exact: true })).toBeDisabled();
  await expect(manual).toBeDisabled();
  expect(writes).toEqual([{ expectedLinkContext: aContext, expectedLinks: [first], links: [first, chosen] }]);
});
