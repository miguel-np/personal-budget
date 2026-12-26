import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BudgetRepository } from '@personal-budget/finance-core';
import type { ActualBudgetAdapter } from '@personal-budget/actual-adapter';
import { BudgetContextManager } from '../../services/api/src/budget-context.js';
import { buildApp } from '../../services/api/src/app.js';
import { loadConfig } from '../../services/api/src/config.js';

const csv = 'date;description;amount\n2026-10-12;Movimiento sintético de bandeja;12,50\n';
let server: ViteDevServer;
let harnessUrl: string;
let cacheDir: string;

test.beforeAll(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'personal-budget-inbox-vite-'));
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('../../apps/web/', import.meta.url)),
    cacheDir,
    plugins: [react()],
    server: { host: '127.0.0.1', port: 0, strictPort: true },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('No se pudo iniciar el servidor sintético aislado.');
  harnessUrl = 'http://127.0.0.1:' + address.port + '/e2e/fixtures/inbox-harness.html';
});

test.afterAll(async () => {
  try {
    await server?.close();
  } finally {
    if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
  }
});

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/budgets', (route) => route.fulfill({ json: {
    data: [{ key: 'a'.repeat(64), active: true }], movementContext: 'c'.repeat(64),
  } }));
  await page.route('**/api/v1/statement-inbox/errors', (route) => route.fulfill({ json: { data: { errors: [] } } }));
});

async function mockInbox(page: Page, status: string) {
  await page.route('**/api/v1/statement-inbox', (route) => route.fulfill({ json: { data: {
    folders: [{ id: 'f1', label: 'Carpeta sintética', enabled: true }],
    statements: [{ id: 's1', folderId: 'f1', name: 'sintetico.csv', format: 'csv', size: csv.length, status, needsReview: false }],
  } } }));
  await page.route('**/api/v1/statement-inbox/statements/s1/file', (route) => route.fulfill({ body: csv, contentType: 'text/csv' }));
}

for (const status of ['partial', 'unknown', 'review', 'validating', 'confirmed', 'imported']) {
  test('recupera ' + status + ' tras recarga con nueva preview y revisión', async ({ page }) => {
    await mockInbox(page, status);
    const previews: Record<string, unknown>[] = [];
    const commits: Record<string, unknown>[] = [];
    await page.route('**/api/v1/import/preview', async (route) => {
      previews.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: true } } });
    });
    await page.route('**/api/v1/import/commit', async (route) => {
      commits.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: false } } });
    });
    await page.goto(harnessUrl);
    await page.reload();
    await expect(page.getByRole('list', { name: 'Extractos disponibles' })).toContainText('Requiere revisión');
    await page.getByRole('button', { name: 'Seleccionar sintetico.csv' }).click();
    await expect(page.getByText('Movimiento sintético de bandeja').first()).toBeVisible();
    const controls = page.locator('.csv-controls-top');
    await controls.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
    await controls.getByLabel('Formato de fecha').selectOption('iso');
    await page.getByRole('button', { name: 'Volver a previsualizar para conciliar' }).click();
    const commit = page.getByRole('button', { name: 'Confirmar importación (1)' });
    await expect(commit).toBeDisabled();
    expect(previews[0]).toMatchObject({ inboxId: 's1' });
    expect(commits).toHaveLength(0);
    await page.getByRole('checkbox', { name: 'He revisado los movimientos del presupuesto y autorizo continuar tras esta nueva previsualización.', exact: true }).check();
    await expect(commit).toBeEnabled();
    await commit.click();
    expect(commits[0]).toMatchObject({ inboxId: 's1', reviewAcknowledged: true });
    expect(previews[0]!.inboxOptions).toEqual({
      format: 'csv', delimiter: ';', decimalSeparator: ',', dateFormat: 'iso', invertSign: false,
      columns: { date: '0', description: '1', amount: '2', debit: '', credit: '', category: '', sourceId: '' },
      duplicatePolicy: null, validOnlyAcknowledged: false,
    });
    expect(commits[0]!.inboxOptions).toEqual(previews[0]!.inboxOptions);
  });
}

test('muestra en español todos los estados acordados', async ({ page }) => {
  const statuses = ['new', 'validating', 'prepared', 'review', 'partial', 'unknown', 'confirmed', 'imported'];
  const labels = ['nuevo', 'en validación', 'preparado', 'en revisión', 'parcial', 'incierto', 'confirmado', 'importado'];
  await page.route('**/api/v1/statement-inbox', (route) => route.fulfill({ json: { data: {
    folders: [],
    statements: statuses.map((status) => ({ id: status, folderId: 'f1', name: status + '.csv', format: 'csv', size: csv.length, status, needsReview: false })),
  } } }));
  await page.goto(harnessUrl);
  const list = page.getByRole('list', { name: 'Extractos disponibles' });
  for (const [index, label] of labels.entries()) {
    await expect(list.locator('li').nth(index)).toContainText('Estado: ' + label);
  }
});

test('cambiar a archivo manual invalida la preview y no conserva inboxId', async ({ page }) => {
  await mockInbox(page, 'ready');
  const previews: Record<string, unknown>[] = [];
  await page.route('**/api/v1/import/preview', async (route) => {
    previews.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: true } } });
  });
  await page.goto(harnessUrl);
  const manual = { name: 'manual.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) };
  await page.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles(manual);
  await page.getByRole('button', { name: 'Seleccionar sintetico.csv' }).click();
  await expect(page.getByLabel('Archivo CSV, OFX o QFX compatible')).toHaveValue('');
  const controls = page.locator('.csv-controls-top');
  await controls.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await controls.getByLabel('Formato de fecha').selectOption('iso');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar importación (1)' })).toBeVisible();
  await page.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles(manual);
  await expect(page.getByRole('button', { name: /Confirmar importación/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar importación (1)' })).toBeVisible();
  expect(previews[0]).toMatchObject({ inboxId: 's1' });
  expect(previews[1]).not.toHaveProperty('inboxId');
  expect(previews[1]).not.toHaveProperty('inboxOptions');
});

test('una preview fallida exige revisión tras volver a previsualizar', async ({ page }) => {
  await mockInbox(page, 'new');
  let previews = 0;
  await page.route('**/api/v1/import/preview', async (route) => {
    previews += 1;
    if (previews === 1) {
      await route.fulfill({ status: 503, json: { error: { message: 'Error sintético' } } });
    } else {
      await route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: true } } });
    }
  });
  await page.goto(harnessUrl);
  await page.getByRole('button', { name: 'Seleccionar sintetico.csv' }).click();
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.locator('.csv-controls-top').getByLabel('Formato de fecha').selectOption('iso');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByText('Error sintético')).toBeVisible();
  await page.getByRole('button', { name: 'Volver a previsualizar para conciliar' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar importación (1)' })).toBeDisabled();
  await page.getByRole('checkbox', { name: 'He revisado los movimientos del presupuesto y autorizo continuar tras esta nueva previsualización.', exact: true }).check();
  await expect(page.getByRole('button', { name: 'Confirmar importación (1)' })).toBeEnabled();
});

test('cambiar a selección manual no elimina la revisión pendiente', async ({ page }) => {
  await mockInbox(page, 'unknown');
  await page.route('**/api/v1/import/preview', (route) =>
    route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: true } } }));
  await page.goto(harnessUrl);
  await page.getByRole('button', { name: 'Seleccionar sintetico.csv' }).click();
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.locator('.csv-controls-top').getByLabel('Formato de fecha').selectOption('iso');
  await page.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({ name: 'manual.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByRole('button', { name: 'Volver a previsualizar para conciliar' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar importación (1)' })).toBeDisabled();
});

test('opciones CSV elegidas se conservan idénticas entre preview y commit', async ({ page }) => {
  const rows = 'date\tdescription\tamount\n2026-10-12\tDuplicado sintético\t12.50\n2026-10-12\tDuplicado sintético\t12.50\n2026-99-99\tRechazado\t1.00\n';
  await page.route('**/api/v1/statement-inbox', (route) => route.fulfill({ json: { data: {
    folders: [], statements: [{ id: 's1', folderId: 'f1', name: 'sintetico.csv', format: 'csv', size: rows.length, status: 'new', needsReview: false }],
  } } }));
  await page.route('**/api/v1/statement-inbox/statements/s1/file', (route) => route.fulfill({ body: rows }));
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/v1/import/{preview,commit}', async (route) => {
    requests.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: route.request().url().endsWith('/preview') } } });
  });
  await page.goto(harnessUrl);
  await page.getByRole('button', { name: 'Seleccionar sintetico.csv' }).click();
  const controls = page.locator('.csv-controls-top');
  await controls.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await controls.getByLabel('Delimitador').selectOption('tab');
  await controls.getByLabel('Formato de fecha').selectOption('iso');
  await controls.getByLabel('Separador decimal').selectOption('.');
  await controls.getByLabel('Signo del importe').selectOption('invert');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  const diagnostics = page.getByRole('region', { name: 'Diagnóstico de filas CSV' });
  await diagnostics.getByRole('radio', { name: /Omitir las copias idénticas/ }).check();
  await diagnostics.getByRole('checkbox', { name: /Confirmo importar solo las filas válidas/ }).check();
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await page.getByRole('button', { name: 'Confirmar importación (1)' }).click();
  expect(requests).toHaveLength(2);
  expect(requests[0]!.inboxOptions).toEqual({
    format: 'csv', delimiter: '\t', decimalSeparator: '.', dateFormat: 'iso', invertSign: true,
    columns: { date: '0', description: '1', amount: '2', debit: '', credit: '', category: '', sourceId: '' },
    duplicatePolicy: 'omit', validOnlyAcknowledged: true,
  });
  expect(requests[1]!.inboxOptions).toEqual(requests[0]!.inboxOptions);
});

test('cambiar cuenta invalida la previsualización anterior', async ({ page }) => {
  await mockInbox(page, 'ready');
  await page.route('**/api/v1/import/preview', (route) => route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: true } } }));
  await page.goto(harnessUrl);
  await page.getByRole('button', { name: 'Seleccionar sintetico.csv' }).click();
  const controls = page.locator('.csv-controls-top');
  await controls.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await controls.getByLabel('Formato de fecha').selectOption('iso');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar importación (1)' })).toBeVisible();
  await controls.getByLabel('Cuenta destino').selectOption('synthetic-account-2');
  await expect(page.getByRole('button', { name: /Confirmar importación/ })).toHaveCount(0);
});

test('cambiar de extracto invalida la preview y usa el nuevo identificador', async ({ page }) => {
  await page.route('**/api/v1/statement-inbox', (route) => route.fulfill({ json: { data: {
    folders: [{ id: 'f1', label: 'Carpeta sintética', enabled: true }],
    statements: ['s1', 's2'].map((id) => ({ id, folderId: 'f1', name: id + '.csv', format: 'csv', size: csv.length, status: 'ready', needsReview: false })),
  } } }));
  await page.route('**/api/v1/statement-inbox/statements/*/file', (route) => route.fulfill({ body: csv, contentType: 'text/csv' }));
  const previews: Record<string, unknown>[] = [];
  await page.route('**/api/v1/import/preview', async (route) => {
    previews.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: true } } });
  });
  await page.goto(harnessUrl);
  await page.getByRole('button', { name: 'Seleccionar s1.csv' }).click();
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.locator('.csv-controls-top').getByLabel('Formato de fecha').selectOption('iso');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar importación (1)' })).toBeVisible();
  await page.getByRole('button', { name: 'Seleccionar s2.csv' }).click();
  await expect(page.getByRole('button', { name: /Confirmar importación/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar importación (1)' })).toBeVisible();
  expect(previews.map((preview) => preview.inboxId)).toEqual(['s1', 's2']);
});

test('extracto OFX de bandeja usa el parser existente y preview de solo lectura', async ({ page }) => {
  const ofx = '<?xml version="1.0" encoding="UTF-8"?><OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS>' +
    '<CURDEF>EUR</CURDEF><BANKACCTFROM><BANKID>1234</BANKID><ACCTID>sintetica</ACCTID></BANKACCTFROM>' +
    '<BANKTRANLIST><STMTTRN><DTPOSTED>20261003</DTPOSTED><TRNAMT>-12.34</TRNAMT>' +
    '<FITID>movimiento-sintetico</FITID><NAME>Pago sintético OFX</NAME></STMTTRN>' +
    '<STMTTRN><DTPOSTED>20261004</DTPOSTED><NAME>Rechazado sintético</NAME></STMTTRN></BANKTRANLIST>' +
    '</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';
  await page.route('**/api/v1/statement-inbox', (route) => route.fulfill({ json: { data: {
    folders: [], statements: [{ id: 'ofx1', folderId: 'f1', name: 'sintetico.ofx', format: 'ofx', size: ofx.length, status: 'ready', needsReview: false }],
  } } }));
  await page.route('**/api/v1/statement-inbox/statements/ofx1/file', (route) => route.fulfill({ body: ofx }));
  let preview: Record<string, unknown> | undefined;
  let commit: Record<string, unknown> | undefined;
  await page.route('**/api/v1/import/preview', async (route) => {
    preview = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: true } } });
  });
  await page.route('**/api/v1/import/commit', async (route) => {
    commit = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: false } } });
  });
  await page.goto(harnessUrl);
  await expect(page.getByText(/Bandeja: el servidor local lee el archivo autorizado/)).toBeVisible();
  await page.getByRole('button', { name: 'Seleccionar sintetico.ofx' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'El servidor local ha leído el archivo autorizado' })).toBeVisible();
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.getByRole('checkbox', { name: /Confirmo importar solo las 1 operaciones válidas/ }).check();
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('cell', { name: 'Pago sintético OFX' })).toBeVisible();
  expect(preview).toMatchObject({ inboxId: 'ofx1', sourceFormat: 'ofx', inboxOptions: { format: 'ofx', rejectedAcknowledged: true } });
  await page.getByRole('button', { name: 'Confirmar importación (1)' }).click();
  expect(commit?.inboxOptions).toEqual(preview?.inboxOptions);
  await page.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({ name: 'manual.ofx', mimeType: 'application/x-ofx', buffer: Buffer.from(ofx) });
  await expect(page.getByRole('status').filter({ hasText: 'El archivo seleccionado manualmente se ha leído y analizado en el navegador' })).toBeVisible();
});

test('explorar y revocar requieren acciones explícitas y muestran resultado', async ({ page }) => {
  await mockInbox(page, 'ready');
  const actions: string[] = [];
  await page.route('**/api/v1/statement-inbox/folders/f1/*', async (route) => {
    actions.push(new URL(route.request().url()).pathname);
    await route.fulfill({ json: { data: {} } });
  });
  await page.goto(harnessUrl);
  await page.getByRole('button', { name: 'Explorar Carpeta sintética' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Exploración solicitada' })).toBeVisible();
  await page.getByRole('button', { name: 'Revocar Carpeta sintética' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(actions).toEqual(['/api/v1/statement-inbox/folders/f1/scan']);
  await page.getByRole('button', { name: 'Revocar Carpeta sintética' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revocar carpeta' }).click();
  await expect.poll(() => actions.length).toBe(2);
  expect(actions[1]).toBe('/api/v1/statement-inbox/folders/f1/revoke');
});

test('avisos periódicos se muestran y pueden reintentarse sin bloquear la importación manual', async ({ page }) => {
  await mockInbox(page, 'new');
  let attempts = 0;
  await page.route('**/api/v1/statement-inbox/errors', async (route) => {
    attempts += 1;
    if (attempts === 1) await route.fulfill({ status: 503, json: { error: { message: 'No disponible.' } } });
    else await route.fulfill({ json: { data: { errors: [{ folderId: 'f1', code: 'SCAN_FAILED', message: 'No se pudo explorar.' }] } } });
  });
  await page.goto(harnessUrl);
  await expect(page.getByText('No se han podido consultar los avisos de exploración. La selección manual sigue disponible.')).toBeVisible();
  await expect(page.getByLabel('Archivo CSV, OFX o QFX compatible')).toBeEnabled();
  await page.getByRole('button', { name: 'Reintentar avisos' }).click();
  await expect(page.getByText('No se pudo explorar. (SCAN_FAILED)')).toBeVisible();
  await expect(page.getByText('No se han podido consultar los avisos de exploración. La selección manual sigue disponible.')).toHaveCount(0);
});

test('controles accesibles en móvil y escritorio', async ({ page }, testInfo) => {
  await mockInbox(page, 'ready');
  for (const [width, theme] of [[320, 'dark'], [768, 'dark'], [1440, 'dark'], [320, 'light'], [1440, 'light']] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(harnessUrl);
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect(page.getByRole('button', { name: 'Seleccionar sintetico.csv' })).toBeVisible();
    const overflow = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('*')]
      .filter((element) => element.getBoundingClientRect().right > innerWidth + 1)
      .map((element) => [element.tagName, element.className, Math.round(element.getBoundingClientRect().right)]));
    expect(overflow).toEqual([]);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Pausar Carpeta sintética' })).toBeFocused();
    const focused = await page.evaluate(() => {
      const rect = document.activeElement!.getBoundingClientRect();
      return rect.width >= 24 && rect.height >= 24 && rect.top >= 0 && rect.bottom <= innerHeight;
    });

    expect(focused).toBe(true);
    for (const name of ['Explorar Carpeta sintética', 'Revocar Carpeta sintética', 'Seleccionar sintetico.csv', 'Actualizar bandeja']) {
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name })).toBeFocused();
    }
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Gestiona las categorías en Presupuestos' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Archivo CSV, OFX o QFX compatible')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByRole('link', { name: 'Gestiona las categorías en Presupuestos' })).toBeFocused();
    const contrast = await page.locator('.statement-inbox .tool-hint').first().evaluate((element) => {
      function luminance(color: string) {
        const values = color.match(/\d+/g)!.slice(0, 3).map(Number).map((value) => {
          const channel = value / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * values[0]! + 0.7152 * values[1]! + 0.0722 * values[2]!;
      }
      const foreground = luminance(getComputedStyle(element).color);
      const background = luminance(getComputedStyle(element.closest('.tool-panel')!).backgroundColor);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: testInfo.outputPath('inbox-' + width + '-' + theme + '.png'), fullPage: true });
  }
});

function createInboxBudgetContext(root: string, repository: BudgetRepository, serverURL: string) {
  const budget = { cloudFileId: 'inbox-synthetic-budget', syncId: 'inbox-synthetic-sync', name: 'Presupuesto sintético' };
  return new BudgetContextManager({
    serverURL, cacheDirectory: join(root, 'cache'), stateDirectory: join(root, 'state'),
    legacyStateDirectory: join(root, 'legacy'),
    createAdapter: (budgetId) => ({
      ...repository, isConfigured: budgetId === budget.syncId,
      listLocalBudgets: async () => [budget],
      getSetupInfo: async () => ({ activeBudgetName: budget.name, budgetNameAvailable: budgetId === budget.syncId }),
      close: async () => {},
    }) as unknown as ActualBudgetAdapter,
  });
}

test('importa un CSV sintético mediante la interfaz y la API reales', async ({ page }) => {
  test.skip(process.platform !== 'linux', 'La bandeja requiere Linux.');
  const root = await mkdtemp(join(tmpdir(), 'personal-budget-inbox-integration-'));
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  let manager: BudgetContextManager | undefined;
  try {
    const folder = join(root, 'folder');
    await mkdir(folder);
    await writeFile(join(folder, 'sintetico.csv'), csv);
    const writes: boolean[] = [];
    const repository: BudgetRepository = {
      isConfigured: true,
      listAccounts: async () => [{ id: 'synthetic-account-1', name: 'Cuenta sintética', closed: false, offBudget: false, currencyCode: 'EUR', currentBalanceMinor: 0 }],
      listCategories: async () => [],
      listTransactions: async () => [],
      importTransactions: async (_account, records, options) => {
        writes.push(options?.dryRun !== false);
        return { added: records.map((record) => record.imported_id!), updated: [], errors: [] };
      },
    };
    const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', APP_STATE_DIR: join(root, 'state'), STATEMENT_INBOX_FOLDERS: JSON.stringify([folder]) });
    const budgetContext = createInboxBudgetContext(root, repository, config.actualServerURL);
    manager = budgetContext;
    app = await buildApp({
      repository: budgetContext.repository,
      budgetContext,
      config: { ...config, get actualDataDir() { return budgetContext.getStateDirectory(); } },
      logger: false,
    });
    const contexts: unknown[] = [];
    let observedContext: unknown;
    const api = app;
    await page.route('**/api/v1/**', async (route) => {
      const request = route.request();
      const payload = request.postData();
      const pathname = new URL(request.url()).pathname;
      const response = await api.inject({
        method: request.method(),
        url: pathname,
        ...(payload ? { headers: { 'content-type': request.headers()['content-type'] ?? 'application/json' }, payload } : {}),
      });
      if (pathname === '/api/v1/budgets') observedContext = response.json().movementContext;
      if (pathname === '/api/v1/import/preview' || pathname === '/api/v1/import/commit') {
        contexts.push(request.postDataJSON().expectedMovementContext);
      }
      const contentType = response.headers['content-type'];
      await route.fulfill({ status: response.statusCode, ...(contentType ? { contentType } : {}), body: response.rawPayload });
    });
    await page.goto(harnessUrl);
    await page.getByRole('button', { name: 'Activar Carpeta 1' }).click();
    await page.getByRole('button', { name: 'Explorar Carpeta 1' }).click();
    await page.getByRole('button', { name: 'Seleccionar sintetico.csv' }).click();
    const controls = page.locator('.csv-controls-top');
    await controls.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
    await controls.getByLabel('Formato de fecha').selectOption('iso');
    await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
    const confirm = page.getByRole('button', { name: 'Confirmar importación (1)' });
    await expect(confirm).toBeVisible();
    expect(writes).toEqual([true]);
    await confirm.click();
    await expect.poll(() => writes).toEqual([true, false]);
    await expect(page.getByRole('list', { name: 'Extractos disponibles' })).toContainText('importado');
    expect(observedContext).toMatch(/^[a-f0-9]{64}$/u);
    expect(contexts).toEqual([observedContext, observedContext]);
  } finally {
    try { await app?.close(); }
    finally {
      try { await manager?.close(); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  }
});

test('compatible QFX from the inbox validates the original filename and keeps the OFX family request', async ({ page }) => {
  const qfx = 'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nSECURITY:NONE\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR<BANKACCTFROM><BANKID>synthetic-bank<ACCTID>synthetic-account</BANKACCTFROM><BANKTRANLIST><STMTTRN><DTPOSTED>20261012<TRNAMT>-12.50<FITID>synthetic-qfx-id<NAME>Pago QFX sintetico</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';
  await page.route('**/api/v1/statement-inbox', route => route.fulfill({ json: { data: {
    folders: [], statements: [{ id: 'qfx1', folderId: 'f1', name: 'sintetico.qfx', format: 'ofx', size: qfx.length, status: 'new', needsReview: false }],
  } } }));
  await page.route('**/api/v1/statement-inbox/statements/qfx1/file', route => route.fulfill({ body: qfx, contentType: 'application/octet-stream' }));
  const previews: unknown[] = [];
  await page.route('**/api/v1/import/preview', route => {
    previews.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: true } } });
  });
  await page.goto(harnessUrl);
  await page.getByRole('button', { name: 'Seleccionar sintetico.qfx' }).click();
  await expect(page.getByRole('region', { name: 'Resumen de validación del extracto QFX compatible' })).toBeVisible();
  await page.locator('.csv-controls-top').getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  await page.getByRole('button', { name: 'Validar y previsualizar' }).click();
  await expect(page.getByRole('cell', { name: 'Pago QFX sintetico' })).toBeVisible();
  expect(previews).toHaveLength(1);
  expect(previews[0]).toMatchObject({ inboxId: 'qfx1', sourceFormat: 'ofx', sourceCurrencyCode: 'EUR', inboxOptions: { format: 'ofx', rejectedAcknowledged: false } });
});
