import { expect, test, type Page } from '@playwright/test';
import { confirmationId, model, openHybrid } from './fixtures/hybrid-analysis.js';

const scope = { mode: 'selected', label: 'Una cuenta', accountNames: ['Cuenta sintética'], accountIds: ['a'] };
const revision = 'a'.repeat(64);
const secondId = 'c0c47146-c783-4066-823d-3cfa3d54b318';
test.use({ timezoneId: 'Europe/Madrid' });
test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

async function mockPlans(page: Page, sendStatus = 429, waitForSend?: Promise<void>) {
  const publicCalls: Record<string, unknown>[] = [];
  const localCalls: Record<string, unknown>[] = [];
  const external: string[] = [];
  page.on('request', request => {
    if (!/^http:\/\/127\.0\.0\.1(?::\d+)?\//u.test(request.url()) && /^https?:/u.test(request.url())) external.push(request.url());
  });
  await page.route('**/api/v1/assistant/plan', async route => {
    const body = route.request().postDataJSON();
    publicCalls.push(body);
    if (body.confirmed && waitForSend) await waitForSend;
    await route.fulfill(body.confirmed ? { status: sendStatus, json: {} }
      : { json: { preview: { model, input: 'Public example' }, confirmationId: publicCalls.length === 1 ? confirmationId : secondId } }).catch(() => undefined);
  });
  await page.route('**/api/v1/assistant/apply-plan', async route => {
    const body = route.request().postDataJSON();
    localCalls.push(body);
    await route.fulfill({ json: body.confirmed ? { data: { accountScope: scope, evidence: {
      currency: 'EUR', period: { startDate: body.startDate, endDate: body.endDate, temporalStatus: 'ended' },
      coverage: { nonTransferCount: 1, excludedTransferCount: 0, unconvertedCount: 0 },
      metrics: [{ operation: 'spending', expenseMinor: 12500 }],
    } } } : { localPreview: { accountScope: scope, currency: 'EUR', revision } } });
  });
  return { publicCalls, localCalls, external };
}

for (const width of [320, 768, 1280]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`direct local template needs no public plan at ${width}px ${theme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      const calls = await mockPlans(page);
      await openHybrid(page, undefined, width);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.getByLabel('Operación de interés').selectOption('spending');
      const view = page.getByRole('button', { name: 'Ver contenido antes de enviar' });
      const template = page.getByRole('button', { name: 'Usar una plantilla local', exact: true });
      await expect(template).toHaveCount(1);
      await expect.soft(view).toHaveClass(/\bprimary\b/u);
      await expect.soft(template).toHaveClass(/\bsecondary\b/u);
      await expect.soft(page.locator('.assistant-hybrid fieldset')).toHaveCSS('display', 'grid');
      await expect.soft(page.getByLabel('Operación de interés').locator('..')).toHaveClass(/\bfield-label\b/u);
      expect.soft((await page.getByLabel('Operación de interés').boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(template).toBeVisible();
      await expect(template).toHaveAccessibleDescription(/No envía nada a OpenAI.*cuentas, las fechas y la divisa/u);
      expect(await view.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(await template.evaluate(el => getComputedStyle(el).backgroundColor));
      for (const button of [view, template]) {
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        const contrast = await button.evaluate(element => {
          const style = getComputedStyle(element);
          const luminance = (color: string) => {
            const channels = color.match(/\d+(?:\.\d+)?/gu)!.slice(0, 3).map(value => {
              const srgb = Number(value) / 255;
              return srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4;
            });
            return channels[0]! * .2126 + channels[1]! * .7152 + channels[2]! * .0722;
          };
          const a = luminance(style.color), b = luminance(style.backgroundColor);
          return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        });
        expect(contrast).toBeGreaterThanOrEqual(4.5);
      }
      await view.focus();
      await page.keyboard.press('Tab');
      await expect(template).toBeFocused();
      await page.locator('.assistant-hybrid').screenshot({ path: testInfo.outputPath('choice.png') });
      expect(calls.publicCalls).toEqual([]);
      expect(calls.localCalls).toEqual([]);
      await page.keyboard.press('Enter');
      await expect(page.getByText('Plantilla de Personal Budget', { exact: true })).toBeVisible();
      await expect(template).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' })).toHaveCount(0);
      const localReview = page.getByRole('button', { name: 'Revisar cuentas y fechas' });
      await expect(localReview).toBeFocused();
      expect(calls.localCalls).toEqual([]);
      await localReview.press('Enter');
      await expect(page.getByLabel('Alcance del cálculo local')).toContainText('Cuenta sintética');
      const localConfirm = page.getByRole('button', { name: 'Confirmar y calcular en local' });
      await expect(localConfirm).toBeFocused();
      await localConfirm.press('Enter');
      await expect(page.getByRole('region', { name: 'Evidencia financiera' })).toContainText(/125,00\s*€/u);
      expect(calls.localCalls).toMatchObject([
        { plan: { version: 1, operations: ['spending'] }, confirmed: false },
        { plan: { version: 1, operations: ['spending'] }, confirmed: true, revision },
      ]);
      expect(calls.publicCalls).toEqual([]);
      expect(calls.external).toEqual([]);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
}

test('choosing a template discards an unsent public preview and a later goal needs a new review', async ({ page }) => {
  const calls = await mockPlans(page);
  await openHybrid(page);
  await page.getByLabel('Operación de interés').selectOption('trend');
  const view = page.getByRole('button', { name: 'Ver contenido antes de enviar' });
  const send = page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' });
  const template = page.getByRole('button', { name: 'Usar una plantilla local', exact: true });
  await view.press('Enter');
  await expect(send).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(template).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Plantilla de Personal Budget', { exact: true })).toBeVisible();
  await expect(page.getByText('Variación del gasto', { exact: true })).toBeVisible();
  await expect(send).toHaveCount(0);
  await expect(page.getByText('Contenido para https://api.openai.com/v1/responses')).toHaveCount(0);
  expect(calls.localCalls).toEqual([]);
  expect(calls.publicCalls).toEqual([{ provider: 'openai', model, goal: 'trend', confirmed: false }]);
  await page.getByLabel('Operación de interés').selectOption('reduce-spending-10');
  await expect(view).toBeVisible();
  await expect(template).toHaveCount(1);
  await expect(send).toHaveCount(0);
  await view.press('Enter');
  await expect(send).toBeFocused();
  expect(calls.publicCalls[1]).toEqual({ provider: 'openai', model, goal: 'reduce-spending-10', confirmed: false });
  expect(calls.localCalls).toEqual([]);
  expect(calls.external).toEqual([]);
});

test('a rejected or limited remote send leaves a single usable local alternative', async ({ page }) => {
  const calls = await mockPlans(page, 429);
  await openHybrid(page);
  const view = page.getByRole('button', { name: 'Ver contenido antes de enviar' });
  const template = page.getByRole('button', { name: 'Usar una plantilla local', exact: true });
  await view.press('Enter');
  await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
  await expect(page.locator('.assistant-hybrid').getByRole('alert')).toContainText('No se pudo obtener el plan de OpenAI');
  await expect(template).toHaveCount(1);
  await expect(view).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(template).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Plantilla de Personal Budget', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Revisar cuentas y fechas' })).toBeFocused();
  expect(calls.localCalls).toEqual([]);
  expect(calls.publicCalls).toEqual([{ provider: 'openai', model, goal: 'spending', confirmed: false },
    { provider: 'openai', model, goal: 'spending', confirmed: true, confirmationId }]);
  expect(calls.external).toEqual([]);
});


test('using a template after cancelling a send keeps the uncertainty notice until local review', async ({ page }) => {
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  const calls = await mockPlans(page, 502, wait);
  try {
    await openHybrid(page);
    await page.getByRole('button', { name: 'Ver contenido antes de enviar' }).press('Enter');
    await page.getByRole('button', { name: 'Confirmar y enviar a OpenAI' }).press('Enter');
    await expect.poll(() => calls.publicCalls).toHaveLength(2);
    const template = page.getByRole('button', { name: 'Usar una plantilla local', exact: true });
    await expect(template).toBeDisabled();
    await page.getByRole('button', { name: 'Cancelar operación' }).press('Enter');
    const notice = page.getByRole('status').filter({ hasText: 'Se dejó de esperar. Si ya se envió a OpenAI, no se puede retirar.' });
    await expect(notice).toBeVisible();
    await expect(template).toBeEnabled();
    await template.press('Enter');
    await expect(page.getByRole('button', { name: 'Revisar cuentas y fechas' })).toBeFocused();
    await expect(notice).toBeVisible();
    expect(calls.publicCalls).toHaveLength(2);
    expect(calls.localCalls).toEqual([]);
    expect(calls.external).toEqual([]);
  } finally { release(); }
});
