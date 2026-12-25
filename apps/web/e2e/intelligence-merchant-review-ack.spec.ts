import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const title = 'Comercio nuevo para revisar: Supermercado sintético';
const uncertain = 'No se ha podido confirmar la clasificación local';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

for (const mismatch of ['findingId', 'action', 'snapshot', 'conflict'] as const) {
  test('a merchant classification receipt with a mismatched ' + mismatch + ' requires readback before another decision', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    const decisions: unknown[] = [];
    let findingsReads = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/v1/intelligence/findings') findingsReads++;
    });
    let failReadback: 'failed' | 'wrong-fingerprint' | null = null;
    await page.route('**/api/v1/intelligence/findings?*', async (route) => {
      const mode = failReadback;
      failReadback = null;
      if (!mode) return route.fallback();
      if (mode === 'failed') {
        return route.fulfill({ status: 503, json: { error: { code: 'SYNTHETIC_UNAVAILABLE', message: 'Consulta sintética no disponible.' } } });
      }
      const response = await route.fetch();
      const payload = await response.json();
      const merchant = payload.data.findings.find((item: { merchantReview?: unknown }) => item.merchantReview);
      expect(merchant).toBeDefined();
      merchant.fingerprint = 'different-readback-fingerprint';
      await route.fulfill({ response, json: payload });
    });
    await page.route('**/api/v1/intelligence/merchant-review', async (route) => {
      const body = route.request().postDataJSON() as { findingId: string; action: string; status: string };
      decisions.push(body);
      if (decisions.length !== 1) return route.fallback();
      if (mismatch === 'conflict') return route.fulfill({ status: 409, json: { error: { code: 'SYNTHETIC_CONFLICT', message: 'Respuesta incierta.' } } });
      // A correctly shaped but unrelated receipt; the fixture has not accepted this decision.
      await route.fulfill({ json: { data: {
        findingId: mismatch === 'findingId' ? 'different-finding' : body.findingId,
        action: mismatch === 'action' ? 'undo' : body.action,
        merchantReview: { status: 'recognized', currentIndex: mismatch === 'snapshot' ? 8 : 0, canUndo: true, canRedo: false,
          history: [{ status: 'recognized', updatedAt: '2026-12-24T10:00:00Z' }] },
      } } });
    });
    await page.goto('/intelligence');
    const card = page.locator('.intelligence-card').filter({ has: page.getByRole('heading', { name: title }) });
    const classification = card.getByRole('region', { name: 'Clasificación local del comercio' });
    const recognize = classification.getByRole('button', { name: 'Lo reconozco', exact: true });
    const noRecognize = classification.getByRole('button', { name: 'No lo reconozco', exact: true });
    await expect(classification).toContainText('Clasificación local: Pendiente de confirmar');
    const readsBefore = findingsReads;
    await recognize.press('Enter');
    const alert = classification.getByRole('alert').filter({ hasText: uncertain });
    await expect(alert).toBeVisible();
    await expect(classification).not.toContainText('Clasificación local: Comercio reconocido');
    await expect(page.getByText('Clasificación local actualizada: Comercio reconocido.', { exact: true })).toHaveCount(0);
    await expect(recognize).toBeDisabled();
    await expect(noRecognize).toBeDisabled();
    const check = classification.getByRole('button', { name: 'Comprobar clasificación', exact: true });
    await expect(check).toBeFocused();
    expect(decisions).toHaveLength(1);
    expect(findingsReads).toBe(readsBefore);
    failReadback = 'failed';
    await check.press('Enter');
    await expect(alert).toContainText('Consulta sintética no disponible.');
    await expect(recognize).toBeDisabled();
    await expect(check).toBeEnabled();
    await expect(check).toBeFocused();
    expect(decisions).toHaveLength(1);
    expect(findingsReads).toBe(readsBefore + 1);
    let failedReads = 1;
    if (mismatch === 'findingId') {
      failReadback = 'wrong-fingerprint';
      await check.press('Enter');
      await expect(alert).toContainText('La consulta no confirma este hallazgo en el ámbito vigente.');
      await expect(recognize).toBeDisabled();
      await expect(check).toBeEnabled();
      expect(decisions).toHaveLength(1);
      failedReads++;
    }
    await check.press('Enter');
    await expect(classification).toContainText('Clasificación local: Pendiente de confirmar');
    await expect(alert).toHaveCount(0);
    await expect(recognize).toBeEnabled();
    await expect(recognize).toBeFocused();
    expect(findingsReads).toBe(readsBefore + failedReads + 1);
    expect(decisions).toHaveLength(1);
    await recognize.press('Enter');
    await expect(classification).toContainText('Clasificación local: Comercio reconocido');
    expect(decisions).toHaveLength(2);
  });
}

test('a lost undo response cannot undo another revision before the current history is read', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const actions: string[] = [];
  let reads = 0;
  page.on('request', (entry) => {
    if (new URL(entry.url()).pathname === '/api/v1/intelligence/findings') reads++;
  });
  await page.route('**/api/v1/intelligence/merchant-review', async (route) => {
    const body = route.request().postDataJSON() as { action: string };
    actions.push(body.action);
    if (body.action !== 'undo') return route.fallback();
    const committed = await route.fetch();
    expect(committed.ok()).toBe(true);
    await route.abort('failed');
  });
  await page.goto('/intelligence');
  const card = page.locator('.intelligence-card').filter({ has: page.getByRole('heading', { name: title }) });
  const classification = card.getByRole('region', { name: 'Clasificación local del comercio' });
  await classification.getByRole('button', { name: 'Lo reconozco', exact: true }).press('Enter');
  await expect(classification).toContainText('Clasificación local: Comercio reconocido');
  await classification.getByRole('button', { name: 'No lo reconozco', exact: true }).press('Enter');
  await expect(classification).toContainText('Clasificación local: Comercio no reconocido');
  await classification.locator('summary').filter({ hasText: 'Historial de clasificación' }).press('Enter');
  await expect(classification.locator('ol li')).toHaveCount(2);
  const undo = classification.getByRole('button', { name: 'Deshacer', exact: true });
  const readsBeforeUndo = reads;
  await undo.press('Enter');
  const alert = classification.getByRole('alert').filter({ hasText: uncertain });
  await expect(alert).toBeVisible();
  await expect(undo).toBeDisabled();
  await expect(classification.getByRole('button', { name: 'Lo reconozco', exact: true })).toBeDisabled();
  expect(actions).toEqual(['set', 'set', 'undo']);
  expect(reads).toBe(readsBeforeUndo);
  await classification.getByRole('button', { name: 'Comprobar clasificación', exact: true }).press('Enter');
  await expect(alert).toHaveCount(0);
  await expect(classification).toContainText('Clasificación local: Comercio reconocido');
  await expect(classification.getByRole('button', { name: 'Rehacer', exact: true })).toBeEnabled();
  await expect(classification.locator('ol li').filter({ hasText: 'Actual' })).toContainText('Comercio reconocido');
  await expect(classification.locator('ol li').filter({ hasText: 'Por rehacer' })).toContainText('Comercio no reconocido');
  expect(actions).toEqual(['set', 'set', 'undo']);
  expect(reads).toBe(readsBeforeUndo + 1);
  expect((await (await request.get(fixture + '/__test__/state')).json()).transactionWrites).toBe(0);
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

test('a late merchant receipt never updates another period or steals focus', async ({ page }) => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const actions: string[] = [];
  await page.route('**/api/v1/intelligence/merchant-review', async (route) => {
    const body = route.request().postDataJSON() as { action: string };
    actions.push(body.action);
    const committed = await route.fetch();
    expect(committed.ok()).toBe(true);
    started.resolve();
    await release.promise;
    await route.fulfill({ response: committed });
  });
  await page.goto('/intelligence');
  const card = page.locator('.intelligence-card').filter({ has: page.getByRole('heading', { name: title }) });
  const classification = card.getByRole('region', { name: 'Clasificación local del comercio' });
  const recognize = classification.getByRole('button', { name: 'Lo reconozco', exact: true });
  const start = page.getByLabel('Desde', { exact: true });
  const originalStart = await start.inputValue();
  const earlier = new Date(originalStart + 'T12:00:00Z');
  earlier.setUTCDate(earlier.getUTCDate() - 1);
  const nextStart = earlier.toISOString().slice(0, 10);
  try {
    await expect(classification).toContainText('Clasificación local: Pendiente de confirmar');
    await recognize.press('Enter');
    await started.promise;
    const nextRead = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/v1/intelligence/findings' &&
      new URL(response.url()).searchParams.get('startDate') === nextStart);
    await start.fill(nextStart);
    await nextRead;
    await expect(classification).toContainText('Clasificación local: Pendiente de confirmar');
    await start.focus();
    const previous = page.waitForResponse((response) => response.url().endsWith('/api/v1/intelligence/merchant-review'));
    release.resolve();
    await (await previous).finished();
    await expect(recognize).toBeEnabled();
    await expect(classification).toContainText('Clasificación local: Pendiente de confirmar');
    await expect(page.getByText('Clasificación local actualizada: Comercio reconocido.', { exact: true })).toHaveCount(0);
    await expect(start).toBeFocused();
    expect(actions).toEqual(['set']);
  } finally { release.resolve(); }
});

test('a new classification cannot replace the previous history with an unrelated receipt', async ({ page }) => {
  const actions: string[] = [];
  await page.route('**/api/v1/intelligence/merchant-review', async (route) => {
    const body = route.request().postDataJSON() as { findingId: string; action: string; status: string };
    actions.push(body.action);
    if (actions.length === 1) return route.fallback();
    await route.fulfill({ json: { data: { findingId: body.findingId, action: body.action, merchantReview: {
      status: body.status, history: [{ status: 'pending', updatedAt: '2026-12-24T10:00:00Z' }, { status: body.status, updatedAt: '2026-12-24T11:00:00Z' }], currentIndex: 1, canUndo: true, canRedo: false,
    } } } });
  });
  await page.goto('/intelligence');
  const classification = page.locator('.intelligence-card').filter({ has: page.getByRole('heading', { name: title }) }).getByRole('region', { name: 'Clasificación local del comercio' });
  await classification.getByRole('button', { name: 'Lo reconozco', exact: true }).press('Enter');
  await expect(classification).toContainText('Clasificación local: Comercio reconocido');
  await classification.getByRole('button', { name: 'No lo reconozco', exact: true }).press('Enter');
  await expect(classification.getByRole('alert')).toContainText(uncertain);
  await expect(classification).toContainText('Clasificación local: Comercio reconocido');
  await classification.getByRole('button', { name: 'Comprobar clasificación' }).press('Enter');
  await expect(classification.getByRole('alert')).toHaveCount(0);
  await expect(classification).toContainText('Clasificación local: Comercio reconocido');
  expect(actions).toEqual(['set', 'set']);
});

test('a changed finding can consult its current classification without attributing the earlier decision', async ({ page }) => {
  let changed = false;
  let decisions = 0;
  await page.route('**/api/v1/intelligence/merchant-review', async (route) => {
    decisions++;
    await route.fulfill({ status: 503, json: { error: { code: 'SYNTHETIC_UNAVAILABLE', message: 'Respuesta incierta.' } } });
  });
  await page.route('**/api/v1/intelligence/findings?*', async (route) => {
    if (!changed) return route.fallback();
    const response = await route.fetch();
    const payload = await response.json();
    const merchant = payload.data.findings.find((item: { merchantReview?: unknown }) => item.merchantReview);
    expect(merchant).toBeDefined();
    merchant.fingerprint = 'changed-visible-fingerprint';
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/intelligence');
  const classification = page.locator('.intelligence-card').filter({ has: page.getByRole('heading', { name: title }) }).getByRole('region', { name: 'Clasificación local del comercio' });
  const recognize = classification.getByRole('button', { name: 'Lo reconozco', exact: true });
  await recognize.press('Enter');
  await expect(classification.getByRole('alert')).toContainText(uncertain);
  changed = true;
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/intelligence/findings');
  await page.getByLabel('Estado de revisión').selectOption('all');
  await refreshed;
  await expect(classification.getByRole('alert')).toContainText(uncertain);
  await expect(recognize).toBeDisabled();
  await classification.getByRole('button', { name: 'Comprobar clasificación' }).press('Enter');
  await expect(classification.getByRole('alert')).toHaveCount(0);
  await expect(recognize).toBeEnabled();
  await expect(page.getByRole('status').filter({ hasText: 'El hallazgo cambió' })).toContainText('no confirma la decisión anterior');
  expect(decisions).toBe(1);
});
