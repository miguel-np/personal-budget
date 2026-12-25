import { expect, test } from '@playwright/test';

const active = {
  status: 'active', includeInNetWorth: true, currency: 'EUR', kind: 'investment_portfolio', valuations: [],
};
const asset = { ...active, id: 'asset-1', name: 'Cartera ficticia' };
const second = { ...active, id: 'asset-2', name: 'Depósito ficticio' };
const archived = { ...active, id: 'asset-3', name: 'Activo archivado ficticio', status: 'archived' };
const receiptDoc = {
  id: 'doc-1', fileName: 'recibo.pdf', displayName: 'Recibo ficticio', mediaType: 'application/pdf', sizeBytes: 1200,
  tags: [], classification: 'receipt', reviewStatus: 'pending', addedAt: '2026-12-01', links: [],
};
const linkContext = 'a'.repeat(64);
const oldDocument = { ...receiptDoc, id: 'doc-2', displayName: 'Contrato archivado ficticio', archivedAt: '2026-12-02' };

test.beforeEach(async ({ request, page }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.route('**/api/v1/wealth/summary', (route) => route.fulfill({ json: { data: {
    asOfDate: '2026-12-14', currency: 'EUR', status: 'incomplete', netWorthMinor: null,
    actual: { netWorthMinor: null, assetsMinor: 0, liabilitiesMinor: 0, accountCount: 3 },
    external: { netWorthMinor: null, assetsMinor: 0, liabilitiesMinor: 0, itemCount: 2 },
    liquidity: { cashLikeExternalMinor: 0 }, warnings: ['Una valoración pendiente.'],
  } } }));
  await page.route('**/api/v1/wealth', (route) => route.fulfill({ json: { data: {
    version: 1, settings: { staleAfterDays: 180, includeOffBudgetAccounts: true },
    assets: [asset, second, archived], accountClassifications: [],
  } } }));
  await page.route('**/api/v1/documents?includeArchived=true', (route) => route.fulfill({ json: { data: [receiptDoc, oldDocument], linkContext } }));
});

test('wealth archives and valuation forms remain independent at a narrow width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/patrimony');
  await expect(page.locator('.wealth-composition')).toContainText('Activos externos');
  await expect(page.locator('.wealth-composition .signed-amount-bar')).toHaveCount(0);
  await page.getByRole('link', { name: 'Ir al inventario' }).press('Enter');
  await expect(page.getByRole('heading', { name: /Activos y pasivos externos/ })).toBeFocused();
  await page.getByRole('checkbox', { name: 'Mostrar archivados', exact: true }).check();
  await expect(page.getByRole('heading', { name: archived.name })).toBeVisible();
  await expect(page.getByRole('heading', { name: oldDocument.displayName })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Mostrar justificantes archivados' }).check();
  await expect(page.getByRole('heading', { name: oldDocument.displayName })).toBeVisible();

  const first = page.locator('.wealth-asset-card').filter({ has: page.getByRole('heading', { name: asset.name }) });
  const other = page.locator('.wealth-asset-card').filter({ has: page.getByRole('heading', { name: second.name }) });
  await first.getByText('Añadir valoración', { exact: true }).press('Enter');
  await other.getByText('Añadir valoración', { exact: true }).press('Enter');
  await first.getByLabel('Importe (EUR)').fill('123,45');
  await expect(other.getByLabel('Importe (EUR)')).toHaveValue('');
  await expect(first.getByLabel('Importe (EUR)')).toHaveValue('123,45');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a document can be linked despite an inventory error and its export attachment is opt-in', async ({ page }) => {
  await page.route('**/api/v1/wealth', (route) => route.fulfill({ status: 503, json: { error: { message: 'Inventario no disponible.' } } }));
  let linked: unknown;
  await page.route('**/api/v1/documents/doc-1/links', async (route) => {
    linked = route.request().postDataJSON();
    await route.fulfill({ json: { data: receiptDoc } });
  });
  await page.goto('/patrimony');
  await expect(page.getByText('No se ha podido cargar el inventario')).toBeVisible();
  const receipt = page.locator('.local-document-card').filter({ has: page.getByRole('heading', { name: receiptDoc.displayName }) });
  await receipt.getByText('Vincular a un movimiento', { exact: true }).press('Enter');
  await receipt.getByText('Opciones avanzadas', { exact: true }).press('Enter');
  await receipt.getByLabel('ID del movimiento').fill('transaccion-ficticia');
  await receipt.getByRole('combobox', { name: 'Cuenta del vínculo manual', exact: true }).selectOption('synthetic-account-1');
  await receipt.getByLabel('Fecha', { exact: true }).fill('2026-12-05');
  await receipt.getByRole('button', { name: 'Guardar vínculo manual' }).click();
  await expect(page.getByText(/Vínculo guardado/)).toBeVisible();
  expect(linked).toEqual({ expectedLinkContext: linkContext, expectedLinks: [], links: [{ transactionId: 'transaccion-ficticia', accountId: 'synthetic-account-1', transactionDate: '2026-12-05' }] });

  const metadata = page.getByRole('checkbox', { name: 'Metadatos y vínculos de justificantes' });
  const files = page.getByRole('checkbox', { name: /Incluir los archivos de los justificantes/ });
  await metadata.check();
  await expect(files).not.toBeChecked();
  await files.check();
  await metadata.uncheck();
  await metadata.check();
  await expect(files).not.toBeChecked();
});


for (const width of [320, 375, 390]) {
  for (const spaced of [false, true]) {
    test(`portable export choices reflow at ${width}px${spaced ? ' with text spacing' : ''}`, async ({ page }) => {
      const exportRequests: string[] = [];
      page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/v1/portable-export') exportRequests.push(request.url());
      });
      await page.setViewportSize({ width, height: 640 });
      await page.goto('/patrimony');
      await expect(page.getByRole('heading', { name: receiptDoc.displayName })).toBeVisible();
      const metadata = page.getByRole('checkbox', { name: 'Metadatos y vínculos de justificantes' });
      const files = page.getByRole('checkbox', { name: /Incluir los archivos de los justificantes/ });
      await metadata.press('Space');
      await expect(metadata).toBeChecked();
      await expect(files).toBeVisible();
      await expect(files).not.toBeChecked();
      const form = page.locator('.portable-export-panel form');
      const measure = await form.evaluate((node, applySpacing) => {
        if (applySpacing) {
          for (const element of document.body.querySelectorAll<HTMLElement>('*')) {
            if (!(element instanceof HTMLElement)) continue;
            element.style.setProperty('line-height', '1.5', 'important');
            element.style.setProperty('letter-spacing', '.12em', 'important');
            element.style.setProperty('word-spacing', '.16em', 'important');
            if (element.tagName === 'P') element.style.setProperty('margin-block-end', '2em', 'important');
          }
        }
        const viewport = document.documentElement.clientWidth;
        const labels = [...node.querySelectorAll<HTMLLabelElement>('label.check-field')];
        return {
          viewport,
          page: document.documentElement.scrollWidth,
          spacing: getComputedStyle(labels.at(-1) ?? node).letterSpacing,
          labels: labels.map((label) => {
            const box = label.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(label);
            const text = [...range.getClientRects()].filter((rect) => rect.width > 0);
            return text.length > 0 && text.every((rect) =>
              rect.left >= Math.max(0, box.left) - 1 && rect.right <= Math.min(viewport, box.right) + 1);
          }),
        };
      }, spaced);
      if (spaced) expect(Number.parseFloat(measure.spacing)).toBeGreaterThan(0);
      expect(measure.page).toBe(measure.viewport);
      expect(measure.labels.length).toBeGreaterThan(1);
      expect(measure.labels.every(Boolean)).toBe(true);
      await expect(files).not.toBeChecked();
      expect(exportRequests).toEqual([]);
    });
  }
}

for (const example of [
  { currency: 'EUR', valid: [['12,34', 1234], ['12.34', 1234], ['0', 0], ['90071992547409,91', Number.MAX_SAFE_INTEGER]], invalid: ['1e3', '0x10', '12,345', '-12', '1 2', '90071992547409,92'] },
  { currency: 'JPY', valid: [['12', 12]], invalid: ['12,5'] },
  { currency: 'KWD', valid: [['12,345', 12345]], invalid: ['12.3456'] },
] as const) {
  test('a valuation validates native precision before saving ' + example.currency, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.emulateMedia({ colorScheme: example.currency === 'KWD' ? 'dark' : 'light' });
    const assetInCurrency = { ...asset, currency: example.currency };
    const saved: { valuedAt: string; amountMinor: number; currency: string; source: string }[] = [];
    await page.route('**/api/v1/wealth', (route) => route.fulfill({ json: { data: {
      version: 1, settings: { staleAfterDays: 180, includeOffBudgetAccounts: true },
      assets: [assetInCurrency], accountClassifications: [],
    } } }));
    await page.route('**/api/v1/wealth/assets/' + asset.id + '/valuations', (route) => {
      expect(route.request().method()).toBe('POST');
      saved.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { data: saved.at(-1) } });
    });

    await page.goto('/patrimony');
    await page.getByText('Añadir valoración', { exact: true }).press('Enter');
    const form = page.getByRole('form', { name: 'Valoración de ' + asset.name });
    const amount = form.getByLabel('Importe (' + example.currency + ')');
    const date = form.getByLabel('Fecha de valoración');
    const save = form.getByRole('button', { name: 'Guardar valoración' });
    await date.fill('2026-12-05');
    await amount.press('Enter');
    expect(saved).toHaveLength(0);
    await expect(amount).toBeFocused();
    for (const invalid of example.invalid) {
      await amount.fill(invalid);
      await save.press('Enter');
      await expect(page.getByRole('alert')).toContainText('Importe');
      expect(saved).toHaveLength(0);
      await expect(amount).toBeFocused();
      await expect(amount).toHaveAttribute('aria-invalid', 'true');
      await expect(amount).toHaveAccessibleDescription(/Importe:/);
      await expect(amount).toHaveValue(invalid);
      await expect(date).toHaveValue('2026-12-05');
    }
    for (const [valid, minor] of example.valid) {
      await date.fill('2026-12-05');
      await amount.fill(valid);
      const response = page.waitForResponse((response) => response.url().endsWith('/valuations'));
      await save.press('Enter');
      expect((await response).status()).toBe(201);
      await expect(page.getByText('Valoración guardada. El historial anterior se conserva.')).toBeVisible();
      expect(saved.at(-1)).toEqual({ valuedAt: '2026-12-05', amountMinor: minor, currency: example.currency, source: 'manual' });
    }
    await amount.fill(example.invalid[0]);
    await save.press('Enter');
    await expect(form.getByRole('alert')).toContainText('Importe');
    await expect(page.getByText('Valoración guardada. El historial anterior se conserva.')).toHaveCount(0);
    expect(saved).toHaveLength(example.valid.length);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}

test('native amounts keep their own scale in the latest valuation and keyboard history', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const fixtures = [
    { id: 'jpy', name: 'Valoración en yenes', currency: 'JPY', current: 1250, previous: 500,
      latestText: /(?:1[.\s]?250\s*(?:JPY|¥)|¥\s*1[.\s]?250)/u, previousText: /(?:500\s*(?:JPY|¥)|¥\s*500)/u },
    { id: 'kwd', name: 'Valoración en dinares', currency: 'KWD', current: 12345, previous: 7001,
      latestText: /12,345\s*KWD/u, previousText: /7,001\s*KWD/u },
    { id: 'eur', name: 'Valoración en euros', currency: 'EUR', current: 1234, previous: 250,
      latestText: /12,34\s*€/u, previousText: /2,50\s*€/u },
    { id: 'upper-eur', name: 'Límite exacto en euros', currency: 'EUR', current: Number.MAX_SAFE_INTEGER, previous: Number.MAX_SAFE_INTEGER - 2,
      latestText: /90[.\s]071[.\s]992[.\s]547[.\s]409,91\s*€/u, previousText: /90[.\s]071[.\s]992[.\s]547[.\s]409,89\s*€/u },
    { id: 'upper-kwd', name: 'Límite exacto en dinares', currency: 'KWD', current: Number.MAX_SAFE_INTEGER, previous: Number.MAX_SAFE_INTEGER - 1,
      latestText: /9[.\s]007[.\s]199[.\s]254[.\s]740,991\s*KWD/u, previousText: /9[.\s]007[.\s]199[.\s]254[.\s]740,990\s*KWD/u },
    { id: 'clf', name: 'Valoración en unidades de fomento', currency: 'CLF', current: 123456, previous: 10001,
      latestText: /12,3456\s*CLF/u, previousText: /1,0001\s*CLF/u },
    { id: 'zero', name: 'Valoración de cero', currency: 'EUR', current: 0, previous: 0,
      latestText: /0,00\s*€/u, previousText: /0,00\s*€/u },
    { id: 'unknown', name: 'Valoración sin precisión', currency: 'ZZZ', current: 100, previous: 0,
      latestText: /No disponible/u, previousText: /No disponible/u },
  ] as const;
  const snapshot = (id: string, currency: string, amountMinor: number, valuedAt: string) => ({
    id, currency, amountMinor, valuedAt, source: 'manual', createdAt: valuedAt + 'T12:00:00Z',
  });
  const assets = fixtures.map(({ id, name, currency, current, previous }) => ({ ...active, id, name, currency,
    valuations: [snapshot(id + '-older', currency, previous, '2026-11-10'),
      snapshot(id + '-latest', currency, current, '2026-12-10')],
  }));
  const withoutValuation = { ...active, id: 'no-valuation', name: 'Todavía sin valoración' };
  const writes: string[] = [];
  let inventoryReads = 0;
  let summaryReads = 0;
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method() + ' ' + path);
    if (path === '/api/v1/wealth') inventoryReads++;
    if (path === '/api/v1/wealth/summary') summaryReads++;
  });
  await page.route('**/api/v1/wealth', (route) => route.fulfill({ json: { data: {
    version: 1, settings: { staleAfterDays: 180, includeOffBudgetAccounts: true },
    assets: [...assets, withoutValuation], accountClassifications: [],
  } } }));
  await page.route('**/api/v1/wealth/summary', (route) => route.fulfill({ json: { data: {
    asOfDate: '2026-12-14', currency: 'JPY', status: 'available', netWorthMinor: 250000,
    actual: { netWorthMinor: 200000, assetsMinor: 200000, liabilitiesMinor: 0, accountCount: 3 },
    external: { netWorthMinor: 50000, assetsMinor: 50000, liabilitiesMinor: 0, itemCount: assets.length },
    liquidity: { cashLikeExternalMinor: 11100 }, warnings: [],
  } } }));

  await page.goto('/patrimony');
  const aggregate = page.getByRole('article', { name: 'Patrimonio neto en JPY' });
  const expectedAggregate = /(?:2[.\s]?500\s*(?:JPY|¥)|¥\s*2[.\s]?500)/u;
  await expect(aggregate.locator('.wealth-net-worth')).toHaveText(expectedAggregate);
  await expect(aggregate).toContainText(/(?:111\s*(?:JPY|¥)|¥\s*111)/u);
  await expect(aggregate.locator('.signed-amount-bar')).toHaveCount(3);
  await page.getByRole('link', { name: 'Ir al inventario' }).press('Enter');
  await expect(page.getByRole('heading', { name: /Activos y pasivos externos/ })).toBeFocused();
  const card = (name: string) => page.locator('.wealth-asset-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
  await expect(card(withoutValuation.name).locator('.wealth-asset-title > strong')).toHaveText('Sin valoración');
  const before = [inventoryReads, summaryReads];

  for (const { name, latestText, previousText } of fixtures) {
    const item = card(name);
    await expect(item.locator('.wealth-asset-title > strong')).toHaveText(latestText);
    const history = item.locator('details').filter({ hasText: 'Historial de 2 valoraciones' });
    const toggle = history.locator('summary');
    await expect(history).not.toHaveAttribute('open', '');
    await toggle.press('Enter');
    await expect(toggle).toBeFocused();
    const rows = history.getByRole('listitem');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('2026-12-10');
    await expect(rows.first()).toContainText(latestText);
    await expect(rows.last()).toContainText('2026-11-10');
    await expect(rows.last()).toContainText(previousText);
    await toggle.press('Space');
    await expect(toggle).toBeFocused();
    await expect(history).not.toHaveAttribute('open', '');
  }
  expect([inventoryReads, summaryReads]).toEqual(before);
  expect(writes).toEqual([]);
  await expect(aggregate.locator('.wealth-net-worth')).toHaveText(expectedAggregate);
  await expect(aggregate.locator('.signed-amount-bar')).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a linked asset never asks for a valuation, but a separate asset still does', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const historical = { ...active, id: 'linked-archive', name: 'Valor vinculado archivado', status: 'archived',
    actualAccountId: 'synthetic-account-2', includeInNetWorth: false,
    valuations: [
      { id: 'stale-1', currency: 'EUR', amountMinor: 1234, source: 'manual', valuedAt: '2026-10-10', createdAt: '2026-10-10T12:00:00Z' },
      { id: 'newer-2', currency: 'EUR', amountMinor: 2345, source: 'manual', valuedAt: '2026-11-10', createdAt: '2026-11-10T12:00:00Z' },
    ],
  };
  const inventory = [asset, second, archived, historical];
  const saved: unknown[] = [];
  const writes: string[] = [];
  page.on('request', (entry) => {
    const path = new URL(entry.url()).pathname;
    if (path.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method() + ' ' + path);
  });
  await page.route('**/api/v1/wealth/summary', (route) => route.fulfill({ json: { data: {
    asOfDate: '2026-12-14', currency: 'EUR', status: 'available', netWorthMinor: 54200,
    actual: { netWorthMinor: 54200, assetsMinor: 54200, liabilitiesMinor: 0, accountCount: 1 },
    external: { netWorthMinor: 0, assetsMinor: 0, liabilitiesMinor: 0, itemCount: 0 },
    liquidity: { cashLikeExternalMinor: 0 }, warnings: [],
  } } }));
  await page.route('**/api/v1/wealth', (route) => route.fulfill({ json: { data: {
    version: 1, settings: { staleAfterDays: 180, includeOffBudgetAccounts: true },
    assets: inventory, accountClassifications: [],
  } } }));
  await page.route('**/api/v1/wealth/assets', async (route) => {
    const body = route.request().postDataJSON();
    saved.push(body);
    const created = { ...active, ...body, id: 'editorial-asset-' + saved.length };
    inventory.push(created);
    await route.fulfill({ json: { data: created } });
  });

  await page.goto('/patrimony');
  const editor = page.locator('.panel').filter({
    has: page.getByRole('heading', { name: 'Añadir activo o pasivo externo', exact: true }),
  });
  const name = editor.getByRole('textbox', { name: 'Nombre', exact: true });
  const submit = editor.getByRole('button', { name: 'Guardar elemento' });
  const account = editor.getByLabel('Cuenta que ya incluye este valor (opcional)');
  const card = (name: string) => page.locator('.wealth-asset-card').filter({
    has: page.getByRole('heading', { name, exact: true }),
  });
  const net = page.getByRole('article', { name: 'Patrimonio neto en EUR' }).locator('.wealth-net-worth');
  await expect(net).toHaveText(/542,00\s*€/u);
  await name.fill('Valor vinculado sintético');
  await account.selectOption('synthetic-account-1');
  await submit.press('Enter');
  const notice = page.getByText('Elemento vinculado a una cuenta.', { exact: false });
  await expect(notice).toContainText('No se suma como elemento externo.');
  await expect(notice).toContainText('solo se refleja si está incluida en Patrimonio.');
  const linked = card('Valor vinculado sintético');
  await expect(linked).toContainText('Activo vinculado · Vigente');
  await expect(linked).toContainText('Vinculado a una cuenta (no suma como elemento externo)');
  await expect(linked.locator('.wealth-asset-title > strong')).toHaveText('Sin importe propio');
  await expect(linked.getByText(/Añade una valoración|Añadir valoración/u)).toHaveCount(0);

  await name.fill('Valor independiente sintético');
  await expect(account).toHaveValue('');
  await submit.press('Enter');
  await expect(page.getByText('Elemento patrimonial guardado.', { exact: false })).toContainText('Añade una valoración fechada');
  const independent = card('Valor independiente sintético');
  await expect(independent).toContainText('Añade una valoración fechada');
  await expect(independent.getByText('Añadir valoración', { exact: true })).toBeVisible();
  await expect(net).toHaveText(/542,00\s*€/u);
  const old = card(historical.name);
  await expect(old).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Mostrar archivados', exact: true }).press('Space');
  await expect(old).toContainText('Activo vinculado · Archivado');
  await expect(old.getByText('Añadir valoración', { exact: true })).toHaveCount(0);
  const history = old.locator('details').filter({ hasText: 'Historial de 2 valoraciones' });
  await history.locator('summary').press('Enter');
  await expect(history.locator('summary')).toBeFocused();
  await expect(history.getByRole('listitem')).toHaveText([/2026-11-10.*23,45\s*€/u, /2026-10-10.*12,34\s*€/u]);
  await expect(card(archived.name).getByText(/Añade una valoración|Añadir valoración/u)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(writes).toEqual(['POST /api/v1/wealth/assets', 'POST /api/v1/wealth/assets']);
  expect(saved).toHaveLength(2);
  expect(saved[0]).toMatchObject({ name: 'Valor vinculado sintético', actualAccountId: 'synthetic-account-1', includeInNetWorth: false });
  expect(saved[1]).toMatchObject({ name: 'Valor independiente sintético', includeInNetWorth: true });
  expect(saved[1]).not.toHaveProperty('actualAccountId');
});


test('finds and links a known movement without typing its identifiers', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const payloads: unknown[] = [];
  let failedSave = true;
  const originalLink = { transactionId: 'original-id', accountId: 'synthetic-account-1', transactionDate: '2026-12-01' };
  const newLink = { transactionId: 'real-id', accountId: 'synthetic-account-1', transactionDate: '2026-12-05' };
  let savedLinks = [originalLink];
  await page.route('**/api/v1/documents?includeArchived=true', route => route.fulfill({ json: { data: [{ ...receiptDoc, links: savedLinks }, oldDocument], linkContext } }));
  const dated = { account: 'synthetic-account-1', date: '2026-12-05', amount: -12550, currencyCode: 'EUR' };
  const searches: string[] = [];
  const slowStarted = Promise.withResolvers<void>();
  const releaseSlow = Promise.withResolvers<void>();
  await page.route('**/api/v1/transactions?*', async route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('accountId')).toBe('synthetic-account-1');
    expect(query.get('startDate')).toBe('2026-12-01');
    expect(query.get('endDate')).toBe('2026-12-31');
    expect(query.get('limit')).toBe('20');
    expect(query.get('expectedLinkContext')).toBe(linkContext);
    const term = query.get('search') ?? '';
    searches.push(term);
    if (term === 'lento') {
      slowStarted.resolve();
      await releaseSlow.promise;
      return route.fulfill({ json: { data: [{ ...dated, id: 'old-id', payee_name: 'Resultado anterior' }],
        pagination: { total: 1, limit: 20, offset: 0 },
        accountScope: { mode: 'all', accountIds: ['synthetic-account-1'] } } }).catch(() => undefined);
    }
    if (term === 'fallo' && searches.filter(value => value === 'fallo').length === 1) {
      return route.fulfill({ status: 503, json: { error: { message: 'Búsqueda temporalmente no disponible.' } } });
    }
    await route.fulfill({ json: { data: [
      { ...dated, id: 'real-id', payee_name: 'Comercio ficticio' },
      { ...dated, id: 'original-id', date: '2026-12-01', payee_name: 'Comercio vinculado' },
      { ...dated, id: 'note-only', notes: 'Descripción sin comercio' },
      { ...dated, id: 'generated:split:0', is_split_child: true, parent_transaction_id: 'generated', payee_name: 'Desglose ficticio' },
      { ...dated, id: 'other-account', account: 'synthetic-account-2', payee_name: 'Otra cuenta ficticia' },
    ], pagination: { total: 5, limit: 20, offset: 0 },
      accountScope: { mode: 'all', accountIds: ['synthetic-account-1'], label: 'Filtro local: Cuenta sintética' },
    } });
  });
  await page.route('**/api/v1/documents/doc-1/links', async route => {
    payloads.push(route.request().postDataJSON());
    if (failedSave) {
      failedSave = false;
      return route.fulfill({ status: 503, json: { error: { message: 'No se pudo guardar el vínculo.' } } });
    }
    savedLinks = [originalLink, newLink];
    return route.fulfill({ json: { data: { ...receiptDoc, links: savedLinks } } });
  });
  await page.goto('/patrimony');
  const receipt = page.locator('.local-document-card').filter({ has: page.getByRole('heading', { name: receiptDoc.displayName }) });
  await receipt.getByText('Vincular a un movimiento', { exact: true }).press('Enter');
  const picker = receipt.getByRole('region', { name: 'Buscar un movimiento' });
  const search = picker.getByRole('button', { name: 'Buscar movimientos' });
  const save = picker.getByRole('button', { name: 'Guardar vínculo', exact: true });
  const term = picker.getByLabel('Concepto o descripción');
  await picker.getByRole('combobox', { name: 'Cuenta', exact: true }).selectOption('synthetic-account-1');
  await picker.getByLabel('Mes del movimiento').fill('2026-12');
  await term.fill('lento');
  await search.press('Enter');
  await slowStarted.promise;
  await term.fill('fallo');
  await search.press('Enter');
  await expect(picker.getByRole('alert')).toContainText('Búsqueda temporalmente no disponible');
  await expect(term).toHaveValue('fallo');
  await expect(save).toBeDisabled();
  await search.press('Enter');
  const choice = picker.getByRole('button', { name: /Comercio ficticio/ });
  await expect(choice).toBeVisible();
  await expect(picker.getByRole('button', { name: /Comercio vinculado/ })).toBeDisabled();
  await expect(picker.getByRole('button', { name: /Descripción sin comercio/ })).toBeVisible();
  releaseSlow.resolve();
  await expect(picker.getByRole('button', { name: /Resultado anterior/ })).toHaveCount(0);
  await expect(picker.getByRole('button', { name: /Desglose ficticio|Otra cuenta ficticia/ })).toHaveCount(0);
  await choice.press('Enter');
  await expect(choice).toHaveAttribute('aria-pressed', 'true');
  await expect(save).toBeEnabled();
  expect(payloads).toEqual([]);

  await term.fill('nuevo');
  await expect(save).toBeDisabled();
  await expect(choice).toHaveCount(0);
  await search.press('Enter');
  await choice.press('Enter');
  await save.press('Enter');
  await expect(page.getByText('No se pudo guardar el vínculo.', { exact: true })).toBeVisible();
  await expect(save).toBeFocused();
  await expect(choice).toHaveAttribute('aria-pressed', 'true');
  expect(payloads).toHaveLength(1);
  await save.press('Enter');
  await expect(page.getByText(/Vínculo guardado/)).toBeVisible();
  expect(payloads).toEqual(Array(2).fill({ expectedLinkContext: linkContext, expectedLinks: [originalLink], links: [originalLink, newLink] }));
  await expect(choice).toBeDisabled();
  await expect(choice).toContainText('Ya vinculado');
  expect(searches).toEqual(['lento', 'fallo', 'fallo', 'nuevo']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const grid = picker.locator('.form-grid');
  for (const [width, columns] of [[320, 1], [768, 3], [1280, 3]] as const) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await grid.evaluate(node => {
      const style = getComputedStyle(node);
      return { display: style.display, columns: style.gridTemplateColumns.split(' ').filter(track => Number.parseFloat(track) > 0).length };
    });
    expect(layout).toEqual({ display: 'grid', columns });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});


test('a change of analysis accounts discards a pending document movement search', async ({ request, page }) => {
  const fixture = 'http://127.0.0.1:3000';
  expect((await request.put(fixture + '/api/v1/preferences/accounts', { data: { mode: 'selected', accountIds: ['synthetic-account-1'] } })).ok()).toBe(true);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const writes: unknown[] = [];
  await page.route('**/api/v1/transactions?*', async route => {
    expect(new URL(route.request().url()).searchParams.get('expectedLinkContext')).toBe(linkContext);
    started.resolve();
    await release.promise;
    await route.fulfill({ json: { data: [{ id: 'old-scope', account: 'synthetic-account-1', date: '2026-12-05', amount: -100,
      currencyCode: 'EUR', payee_name: 'Movimiento de la cuenta anterior' }], pagination: { total: 1, limit: 20, offset: 0 },
      accountScope: { mode: 'selected', accountIds: ['synthetic-account-1'] } } }).catch(() => undefined);
  });
  await page.route('**/api/v1/documents/doc-1/links', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: receiptDoc } });
  });
  await page.goto('/patrimony');
  const receipt = page.locator('.local-document-card').filter({ has: page.getByRole('heading', { name: receiptDoc.displayName }) });
  await receipt.getByText('Vincular a un movimiento', { exact: true }).press('Enter');
  const picker = receipt.getByRole('region', { name: 'Buscar un movimiento' });
  await picker.getByRole('combobox', { name: 'Cuenta', exact: true }).selectOption('synthetic-account-1');
  await picker.getByLabel('Mes del movimiento').fill('2026-12');
  await picker.getByRole('button', { name: 'Buscar movimientos' }).press('Enter');
  await started.promise;
  try {
    await page.getByRole('link', { name: 'Cambiar cuentas del análisis', exact: true }).press('Enter');
    const chooser = page.getByRole('group', { name: 'Cuentas seleccionadas para análisis' });
    await chooser.getByRole('checkbox', { name: 'Cuenta sintética secundaria', exact: true }).check();
    await chooser.getByRole('checkbox', { name: 'Cuenta sintética', exact: true }).uncheck();
    await page.getByRole('button', { name: 'Guardar ámbito' }).press('Enter');
    await expect(picker.getByRole('combobox', { name: 'Cuenta', exact: true }).locator('option[value="synthetic-account-1"]')).toHaveCount(0);
  } finally { release.resolve(); }
  await expect(picker.getByRole('button', { name: /Movimiento de la cuenta anterior/ })).toHaveCount(0);
  await expect(picker.getByRole('button', { name: 'Guardar vínculo', exact: true })).toBeDisabled();
  expect(writes).toEqual([]);
});
