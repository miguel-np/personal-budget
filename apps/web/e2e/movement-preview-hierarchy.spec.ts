import { expect, test, type Locator, type Page } from '@playwright/test';
import { syntheticOfx } from './fixtures/synthetic-ofx.js';

const fixture = 'http://127.0.0.1:3000';

async function styleOf(button: Locator) {
  return button.evaluate(element => {
    const css = getComputedStyle(element);
    const token = (name: string) => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(' + name + ')';
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    };
    return {
      fill: css.backgroundColor, primary: token('--action-fill'), secondary: token('--control-surface'),
      height: element.getBoundingClientRect().height, width: element.getBoundingClientRect().width,
    };
  });
}

async function initialHierarchy(preview: Locator, confirm: Locator) {
  await expect(preview).toBeEnabled();
  await expect(preview).toHaveClass(/\bprimary\b/u);
  await expect(confirm).toHaveCount(0);
  const { primary } = await styleOf(preview);
  await expect(preview).toHaveCSS('background-color', primary);
}

async function confirmedHierarchy(page: Page, preview: Locator, confirm: Locator, width: number) {
  await expect(confirm).toBeEnabled();
  await expect(preview).toBeEnabled();
  await expect.soft(preview).toHaveClass(/\bsecondary\b/u, { timeout: 500 });
  await expect(confirm).toHaveClass(/\bprimary\b/u);
  const [reviewTokens, confirmTokens] = await Promise.all([styleOf(preview), styleOf(confirm)]);
  await expect(preview).toHaveCSS('background-color', reviewTokens.secondary);
  await expect(confirm).toHaveCSS('background-color', confirmTokens.primary);
  const [reviewStyle, confirmStyle] = await Promise.all([styleOf(preview), styleOf(confirm)]);
  expect.soft(reviewStyle.fill).toBe(reviewStyle.secondary);
  expect.soft(confirmStyle.fill).toBe(confirmStyle.primary);
  expect.soft(reviewStyle.fill).not.toBe(confirmStyle.fill);
  for (const style of [reviewStyle, confirmStyle]) {
    expect(style.height).toBeGreaterThanOrEqual(44);
    expect(style.width).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
}

async function openMovements(page: Page) {
  await page.goto('/movements');
  await expect(page.getByRole('heading', { name: 'Transacciones' })).toBeVisible();
}

async function manualReview(page: Page, width: number) {
  await openMovements(page);
  await page.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
  const panel = page.locator('form.tool-panel').filter({ has: page.getByRole('heading', { name: 'Registrar movimiento' }) });
  const amount = panel.getByRole('textbox', { name: /^Importe/u });
  await amount.fill('-12,50');
  await panel.getByLabel('Concepto', { exact: true }).fill('Gasto sintético del hogar');
  const preview = panel.getByRole('button', { name: 'Previsualizar', exact: true });
  const confirm = panel.getByRole('button', { name: 'Confirmar y registrar' });
  await initialHierarchy(preview, confirm);
  await amount.press('Enter');
  await confirmedHierarchy(page, preview, confirm, width);
  await amount.fill('-14,00');
  await initialHierarchy(preview, confirm);
  await preview.press('Enter');
  await confirmedHierarchy(page, preview, confirm, width);
  await panel.getByRole('button', { name: 'Cancelar', exact: true }).press('Enter');
  await expect(preview).toBeFocused();
  await initialHierarchy(preview, confirm);
}

async function transferReview(page: Page, width: number) {
  await openMovements(page);
  await page.getByRole('button', { name: 'Registrar un traspaso' }).press('Enter');
  const panel = page.locator('form.tool-panel').filter({ has: page.getByRole('heading', { name: 'Traspaso entre cuentas' }) });
  await panel.getByLabel('Cuenta de origen').selectOption('synthetic-account-1');
  await panel.getByLabel('Cuenta de destino').selectOption('synthetic-account-transfer-eur');
  const amount = panel.getByLabel(/Importe positivo/u);
  await amount.fill('25,50');
  const preview = panel.getByRole('button', { name: 'Previsualizar transferencia' });
  const confirm = panel.getByRole('button', { name: 'Confirmar transferencia' });
  await initialHierarchy(preview, confirm);
  await amount.press('Enter');
  await confirmedHierarchy(page, preview, confirm, width);
  await amount.fill('20,00');
  await initialHierarchy(preview, confirm);
  await preview.press('Enter');
  await confirmedHierarchy(page, preview, confirm, width);
  await panel.getByRole('button', { name: 'Cancelar previsualización' }).press('Enter');
  await initialHierarchy(preview, confirm);
}

async function statementReview(page: Page, width: number, kind: 'csv' | 'ofx') {
  await openMovements(page);
  await page.getByRole('button', { name: 'Importar un extracto' }).press('Enter');
  const panel = page.locator('.import-panel');
  await panel.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({
    name: 'extracto-sintetico.' + kind, mimeType: kind === 'csv' ? 'text/csv' : 'application/x-ofx',
    buffer: kind === 'csv' ? Buffer.from('date;description;amount\n2026-10-12;Extracto sintético;12,50\n') : syntheticOfx(),
  });
  await panel.getByLabel('Cuenta destino').selectOption('synthetic-account-1');
  if (kind === 'csv') {
    await panel.getByLabel('Formato de fecha').selectOption('iso');
    await panel.getByLabel('Separador decimal').selectOption(',');
  }
  const preview = panel.getByRole('button', { name: 'Validar y previsualizar' });
  const confirm = panel.getByRole('button', { name: 'Confirmar importación (1)' });
  await initialHierarchy(preview, confirm);
  await preview.press('Enter');
  await confirmedHierarchy(page, preview, confirm, width);
  await panel.getByRole('button', { name: 'Cancelar', exact: true }).press('Enter');
  await expect(preview).toBeFocused();
  await initialHierarchy(preview, confirm);
}

for (const width of [320, 768, 1280]) {
  for (const theme of ['light', 'dark'] as const) {
    test('only the actionable next step is primary in movement reviews at ' + width + ' ' + theme, async ({ page, request }) => {
      const reset = await request.post(fixture + '/__test__/reset');
      await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      const calls: string[] = [];
      await page.route('**/api/**', route => {
        const r = route.request(), path = new URL(r.url()).pathname;
        if (r.method() === 'GET') return route.fallback();
        calls.push(r.method() + ' ' + path);
        if (r.method() === 'POST' && ['/api/v1/import/preview', '/api/v1/transfers/preview'].includes(path)) return route.fallback();
        return route.abort();
      });
      await manualReview(page, width);
      await transferReview(page, width);
      await statementReview(page, width, 'csv');
      await statementReview(page, width, 'ofx');
      expect(calls).toEqual([
        'POST /api/v1/import/preview', 'POST /api/v1/import/preview',
        'POST /api/v1/transfers/preview', 'POST /api/v1/transfers/preview',
        'POST /api/v1/import/preview', 'POST /api/v1/import/preview',
      ]);
      const state = await (await request.get(fixture + '/__test__/state')).json();
      expect(state.commitCount + state.transactionWrites + state.transferCommitCount).toBe(0);
    });
  }
}

for (const theme of ['light', 'dark'] as const) {
  test('transfer heading fits with a wider fallback font at 320 ' + theme, async ({ page, request }) => {
    await request.post(fixture + '/__test__/reset');
    await page.setViewportSize({ width: 320, height: 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await openMovements(page);
    await page.evaluate(() => document.documentElement.style.setProperty('font-family', 'DejaVu Sans, sans-serif', 'important'));
    await page.getByRole('button', { name: 'Registrar un traspaso' }).press('Enter');
    const heading = page.locator('form.tool-panel .panel-heading').filter({ has: page.getByRole('heading', { name: 'Traspaso entre cuentas' }) });
    await expect(heading.getByText('Importe en moneda de las cuentas')).toBeVisible();
    const geometry = await heading.evaluate(element => ({
      headingRight: element.getBoundingClientRect().right,
      childRight: Math.max(...Array.from(element.children, child => child.getBoundingClientRect().right)),
      pageWidth: document.documentElement.scrollWidth,
    }));
    expect(geometry.childRight).toBeLessThanOrEqual(geometry.headingRight + 1);
    expect(geometry.pageWidth).toBeLessThanOrEqual(321);
  });
}
