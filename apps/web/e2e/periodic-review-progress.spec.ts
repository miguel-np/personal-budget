import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const endpoint = '/api/v1/reviews/periodic';
const pattern = '**' + endpoint;
const overviewName = 'Periodo y progreso de la revisión';

test.use({ timezoneId: 'UTC' });
test.beforeEach(async ({ request, page }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  expect(reset.ok()).toBe(true);
  const { fixtureTime } = await reset.json() as { fixtureTime: string };
  await page.clock.setFixedTime(new Date(fixtureTime));
});

test('postponement is not a review, even when the sole finding stays postponed after regeneration', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  const writes: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  const overview = page.getByRole('article', { name: overviewName });
  const counts = overview.locator('dl[aria-label="Progreso de los hallazgos"] dd');
  await expect(counts).toHaveText(['0', '0', '1']);
  await expect(overview.getByRole('progressbar', { name: 'Hallazgos revisados' })).toHaveAttribute('value', '0');
  const finding = page.locator('[data-review-finding]').first();
  await overview.getByRole('button', { name: 'Ir al primer pendiente' }).press('Enter');
  await expect(finding.getByRole('heading')).toBeFocused();
  const patch = page.waitForResponse((response) => response.url().includes(endpoint + '/') && response.request().method() === 'PATCH');
  await finding.getByRole('button', { name: 'Aplazar 7 días' }).press('Enter');
  const saved = await (await patch).json();
  expect(saved.data).toMatchObject({ status: 'completed', items: [{ status: 'postponed' }] });
  await expect(finding.getByRole('heading')).toBeFocused();
  await expect(overview.getByText('Con puntos aplazados', { exact: true })).toBeVisible();
  await expect(counts).toHaveText(['0', '1', '0']);
  await expect(overview.getByRole('progressbar', { name: 'Hallazgos revisados' })).toHaveAttribute('value', '0');
  await expect(overview.getByRole('button', { name: 'Ir al primer pendiente' })).toHaveCount(0);
  const history = page.locator('.periodic-review-history');
  await expect(history.getByText('Revisados: 0 · Aplazados: 1 · Pendientes: 0')).toBeVisible();
  await page.getByRole('button', { name: 'Volver a generar' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeFocused();
  await expect(counts).toHaveText(['0', '1', '0']);
  await expect(page.getByText(/Revisión completada|Hallazgos revisados/)).toHaveCount(0);
  expect(writes).toEqual(['POST', 'PATCH', 'POST']);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('an explicitly reviewed finding reads as reviewed, not postponed', async ({ page }) => {
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  await page.getByRole('button', { name: 'Marcar revisado' }).first().press('Enter');
  const overview = page.getByRole('article', { name: overviewName });
  await expect(overview.getByText('Hallazgos revisados', { exact: true })).toBeVisible();
  await expect(overview.locator('dl[aria-label="Progreso de los hallazgos"] dd')).toHaveText(['1', '0', '0']);
});

test('zero findings are not a completed review and partial history cannot claim counts', async ({ page }) => {
  await page.route(pattern, async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    if (route.request().method() === 'GET') {
      const run = payload.data.reviews[0];
      if (run) {
        run.items = [];
        run.status = 'completed';
        payload.data.reviews.push({ ...run, id: 'legacy-partial-synthetic', items: [{ findingId: 'missing-status' }] });
      }
    } else {
      payload.data.findings = [];
      payload.data.run.items = [];
      payload.data.run.status = 'completed';
    }
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  const overview = page.getByRole('article', { name: overviewName });
  await expect(overview.getByText('Sin hallazgos', { exact: true })).toBeVisible();
  await expect(overview.locator('dl[aria-label="Progreso de los hallazgos"]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No hay hallazgos para este periodo' })).toBeVisible();
  const history = page.locator('.periodic-review-history');
  await expect(history.getByText('Sin puntos guardados', { exact: true })).toBeVisible();
  await expect(history.getByText('Progreso no disponible', { exact: true })).toBeVisible();
  await expect(history.getByText(/Revisados: 0/)).toHaveCount(0);
});


test('expected and dismissed findings are not decisions in the review', async ({ page }) => {
  let onlyExcluded = false;
  await page.route(pattern, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    const currentFinding = payload.data.findings[0];
    // The production service returns the excluded findings but omits their run items.
    const excluded = [{ ...currentFinding, id: 'synthetic-expected', reviewStatus: 'expected' },
      { ...currentFinding, id: 'synthetic-dismissed', reviewStatus: 'dismissed' }];
    if (onlyExcluded) {
      payload.data.findings = excluded;
      payload.data.run.items = [];
      payload.data.run.status = 'completed';
    } else {
      payload.data.findings.push(...excluded);
    }
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  const overview = page.getByRole('article', { name: overviewName });
  const counts = overview.locator('dl[aria-label="Progreso de los hallazgos"]');
  await expect(counts.locator('dd')).toHaveText(['0', '0', '1']);
  await expect(page.locator('[data-review-finding]')).toHaveCount(1);
  onlyExcluded = true;
  await page.getByRole('button', { name: 'Volver a generar' }).press('Enter');
  await expect(overview.getByText('Sin puntos que requieran revisión', { exact: true })).toBeVisible();
  await expect(overview.getByText('Sin hallazgos', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No hay puntos que requieran revisión' })).toBeVisible();
  await expect(counts).toHaveCount(0);
  await expect(page.locator('[data-review-finding]')).toHaveCount(0);
});
