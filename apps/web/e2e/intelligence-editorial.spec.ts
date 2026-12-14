import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('explains which accounts and currency are analyzed and recovers from empty filters', async ({ page }) => {
  await page.goto('/intelligence');
  await expect(page.locator('.intelligence-scope')).toContainText('Todas las cuentas abiertas');
  await expect(page.locator('.intelligence-scope')).toContainText('EUR');
  await page.getByRole('link', { name: 'Cambiar cuentas del análisis' }).click();
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeFocused();
  await page.getByLabel('Seleccionar cuentas').check();
  await page.getByRole('checkbox', { name: 'Cuenta sintética secundaria' }).check();
  await page.getByRole('button', { name: 'Guardar ámbito' }).click();
  await expect(page.locator('.intelligence-scope')).toContainText('Ámbito seleccionado');
  await expect(page.getByLabel('Ventanas históricas de referencia')).toBeHidden();
  await page.getByText('Ajustar la detección de anomalías', { exact: true }).click();
  await expect(page.getByLabel('Ventanas históricas de referencia')).toHaveValue('6');
  await page.getByLabel('Tipo de hallazgo').selectOption('goal-progress');
  await expect(page.getByRole('heading', { name: 'No hay hallazgos con estos filtros' })).toBeVisible();
  await page.getByRole('button', { name: 'Mostrar todos los hallazgos' }).click();
  await expect(page.getByLabel('Estado de revisión')).toHaveValue('all');
  await expect(page.getByRole('heading', { name: 'Hay movimientos pendientes de clasificar' })).toBeVisible();
});

test('invalid dates are actionable without a retry button or request', async ({ page }) => {
  await page.goto('/intelligence');
  await expect(page.locator('.intelligence-scope')).toBeVisible();
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/intelligence/findings') && new URL(request.url()).searchParams.has('referenceWindows')) requests.push(request.url());
  });
  const start = page.getByLabel('Desde', { exact: true });
  const end = page.getByLabel('Hasta', { exact: true });
  const originalStart = await start.inputValue();
  await start.fill('2099-01-01');
  await expect(start).toHaveAttribute('aria-invalid', 'true');
  await expect(end).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toContainText('La fecha inicial no puede ser posterior');
  await expect(page.getByRole('button', { name: 'Reintentar' })).toHaveCount(0);
  expect(requests).toEqual([]);
  await start.fill(originalStart);
  await expect(start).toHaveAttribute('aria-invalid', 'false');
  await expect(page.locator('.intelligence-scope')).toBeVisible();
  expect(requests).toHaveLength(1);
});

test('the filters, evidence and review fit at 320 pixels in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/intelligence');
  const finding = page.locator('.intelligence-card').first();
  const evidence = finding.getByText('Ver evidencia y criterio');
  await expect(evidence).toBeVisible();
  await evidence.focus();
  await evidence.press('Enter');
  await expect(finding.locator('.intelligence-evidence')).toHaveAttribute('open', '');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await expect(finding.getByRole('button', { name: 'Marcar útil' })).toBeVisible();
  }
});

test('financial intelligence distinguishes empty filters, an empty period and a recoverable API error', async ({ page }) => {
  let mode: 'empty' | 'error' = 'empty';
  await page.route('**/api/v1/intelligence/findings*', async (route) => {
    if (mode === 'empty') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            schemaVersion: 1, findings: [], warnings: [], period: { startDate: '2026-10-01', endDate: '2026-10-29' },
            accountScope: { label: 'Todas las cuentas abiertas' }, currency: 'EUR',
            calculatedAt: new Date().toISOString(), aiEnabled: false,
            qualityMetrics: { feedbackCount: 0, usefulCount: 0, expectedCount: 0, dismissedCount: 0, dismissalRatePercent: null, note: 'Métrica sintética.' },
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'UPSTREAM_ERROR', message: 'Error sintético de API' } }),
    });
  });
  await page.goto('/intelligence');
  await expect(page.getByRole('heading', { name: 'No hay hallazgos con estos filtros' })).toBeVisible();
  await page.getByRole('button', { name: 'Mostrar todos los hallazgos' }).click();
  await expect(page.getByRole('heading', { name: 'Sin hallazgos para este periodo' })).toBeVisible();
  await page.getByLabel('Desde').fill('2026-09-01');
  await page.getByLabel('Hasta').fill('2026-09-30');
  await expect(page.getByLabel('Desde')).toHaveValue('2026-09-01');
  await expect(page.getByLabel('Hasta')).toHaveValue('2026-09-30');
  mode = 'error';
  await page.goto('/intelligence');
  await expect(page.getByText('No se ha podido cargar la inteligencia financiera')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Error sintético de API');
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
  mode = 'empty';
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByRole('heading', { name: 'No hay hallazgos con estos filtros' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
