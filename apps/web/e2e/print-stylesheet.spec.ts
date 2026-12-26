import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const stylesheet = '**/personal-budget-print.css';
type PrintObservation = { font: string; margin: string; collapse: string; openerCleared: boolean };

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

async function instrumentPrint(context: BrowserContext) {
  const observations: PrintObservation[] = [];
  await context.exposeBinding('recordSyntheticPrint', (_source, observation: PrintObservation) => { observations.push(observation); });
  await context.addInitScript(() => {
    window.print = () => {
      const table = document.querySelector('table');
      const observation = { font: getComputedStyle(document.body).fontFamily, margin: getComputedStyle(document.body).margin,
        collapse: table ? getComputedStyle(table).borderCollapse : '', openerCleared: window.opener === null };
      void (window as unknown as { recordSyntheticPrint: (value: PrintObservation) => Promise<void> }).recordSyntheticPrint(observation);
    };
  });
  return () => observations;
}

async function previewReport(page: Page, annex = false) {
  await page.goto('/reports');
  const panel = page.getByRole('region', { name: 'Exportación de informes' });
  await panel.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
  const preview = panel.getByRole('region', { name: 'Previsualización de exportación del informe' });
  if (annex) await preview.getByRole('checkbox', { name: /Incluir anexo/ }).check();
  return { panel, preview };
}

function deferred() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

test('loads the fixed local stylesheet before invoking print exactly once', async ({ page, context }) => {
  const pending = deferred();
  const seen: { url: string; method: string; referrer: string }[] = [];
  await context.route(stylesheet, async route => {
    const request = route.request();
    seen.push({ url: request.url(), method: request.method(), referrer: request.headers().referer ?? '' });
    await pending.wait;
    await route.continue().catch(() => undefined);
  });
  const { panel, preview } = await previewReport(page);
  const calls = await instrumentPrint(context);
  try {
    const [popup] = await Promise.all([page.waitForEvent('popup'), preview.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
    await expect.poll(() => seen.length).toBe(1);
    expect(await calls()).toEqual([]);
    expect(seen).toEqual([{ url: 'http://127.0.0.1:4173/personal-budget-print.css', method: 'GET', referrer: '' }]);
    expect(popup.url()).toBe('http://127.0.0.1:4173/personal-budget-print.html');
    pending.release();
    await expect.poll(calls).toEqual([{ font: expect.stringMatching(/Arial/u), margin: '0px', collapse: 'collapse', openerCleared: true }]);
    await expect(panel.getByRole('status')).toContainText('Se ha abierto el informe imprimible');
    await expect(popup.locator('h1')).toHaveCSS('font-size', '22px');
    await popup.close();
  } finally { pending.release(); }
});

test('stylesheet failure never prints an unstyled report, and retry is manual', async ({ page, context }) => {
  await context.route(stylesheet, route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing' }));
  const { panel, preview } = await previewReport(page);
  const calls = await instrumentPrint(context);
  const other = await context.newPage();
  const [popup] = await Promise.all([page.waitForEvent('popup'), preview.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
  await expect(panel.getByRole('alert')).toContainText('No se pudieron cargar los estilos de impresión');
  expect(await calls()).toEqual([]);
  expect(other.isClosed()).toBe(false);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await context.unroute(stylesheet);
  const [retry] = await Promise.all([page.waitForEvent('popup'), preview.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
  await expect.poll(calls).toHaveLength(1);
  await expect(retry.locator('table').first()).toHaveCSS('border-collapse', 'collapse');
  await retry.close();
  await other.close();
});

test('canceling an annex waiting for styles closes only the owned popup without printing', async ({ page, context }) => {
  const pending = deferred();
  let requests = 0;
  await context.route(stylesheet, async route => { requests += 1; await pending.wait; await route.continue().catch(() => undefined); });
  const { panel, preview } = await previewReport(page, true);
  const calls = await instrumentPrint(context);
  const other = await context.newPage();
  try {
    const [popup] = await Promise.all([page.waitForEvent('popup'), preview.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
    await expect.poll(() => requests).toBe(1);
    expect(await calls()).toEqual([]);
    const closed = popup.waitForEvent('close');
    await preview.getByRole('button', { name: 'Cancelar' }).press('Enter');
    await closed;
    pending.release();
    expect(await calls()).toEqual([]);
    expect(other.isClosed()).toBe(false);
    await expect(panel.getByRole('status')).toContainText('No se ha creado ningún archivo');
  } finally { pending.release(); await other.close(); }
});

for (const action of ['navigate', 'close'] as const) {
  test(`does not print or close an unrelated window if the reserved popup is ${action}d`, async ({ page, context }) => {
    const pending = deferred();
    let requests = 0;
    await context.route(stylesheet, async route => { requests += 1; await pending.wait; await route.continue().catch(() => undefined); });
    const { panel, preview } = await previewReport(page);
    const calls = await instrumentPrint(context);
    try {
      const [popup] = await Promise.all([page.waitForEvent('popup'), preview.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
      await expect.poll(() => requests).toBe(1);
      if (action === 'navigate') await popup.goto('http://127.0.0.1:4173/health');
      else await popup.close();
      pending.release();
      await expect(panel.getByRole('alert')).toContainText('Se cerró o cambió la ventana de impresión');
      expect(await calls()).toEqual([]);
      if (action === 'navigate') {
        expect(popup.isClosed()).toBe(false);
        expect(popup.url()).toBe('http://127.0.0.1:4173/health');
        await popup.close();
      }
    } finally { pending.release(); }
  });
}

for (const navigation of ['reload', 'back'] as const) {
  test(`does not print in a reused shell while the annex request is pending: ${navigation}`, async ({ page, context }) => {
    const pending = deferred();
    let requests = 0;
    await page.route(url => url.pathname === '/api/v1/transactions' && url.searchParams.get('limit') === '200', async route => {
      requests += 1;
      await pending.wait;
      await route.continue().catch(() => undefined);
    });
    const { panel, preview } = await previewReport(page, true);
    const calls = await instrumentPrint(context);
    try {
      const [popup] = await Promise.all([page.waitForEvent('popup'), preview.getByRole('button', { name: 'Imprimir / Guardar como PDF' }).press('Enter')]);
      await expect.poll(() => requests).toBe(1);
      await expect(popup.locator('body')).toHaveCSS('font-family', /Arial/u);
      if (navigation === 'reload') await popup.reload();
      else { await popup.goto('http://127.0.0.1:4173/health'); await popup.goBack(); }
      await expect(popup.locator('body')).toHaveCSS('font-family', /Arial/u);
      pending.release();
      await expect(panel.getByRole('alert')).toContainText('Se cerró o cambió la ventana de impresión');
      expect(await calls()).toEqual([]);
      expect(popup.isClosed()).toBe(false);
      await expect(popup.getByText('Preparando el informe localmente…')).toBeVisible();
      await popup.close();
    } finally { pending.release(); }
  });
}
