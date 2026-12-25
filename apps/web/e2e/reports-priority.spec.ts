import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('report export precedes optional official-index comparisons and keeps their draft', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const externalQueries: string[] = [];
  await page.route(/\/api\/v1\/reports\/(?:category-cpi|hicp)$/, route => {
    externalQueries.push(route.request().url());
    return route.abort();
  });
  await page.goto('/reports');
  const compare = page.getByRole('heading', { name: 'Periodo actual y anterior' });
  const chart = page.getByRole('heading', { name: 'Gasto por categoría', exact: true });
  const exportHeading = page.getByRole('heading', { name: 'Exportar informe', exact: true });
  const cpi = page.getByText('Comparar gasto con el IPC', { exact: true });
  const hicp = page.getByText('Comparar inflación histórica entre países', { exact: true });
  for (const locator of [compare, chart, exportHeading, cpi, hicp]) await expect(locator).toBeVisible();
  expect(await page.evaluate(() => {
    const ordered = ['.report-comparison', '.report-distribution', '.report-export-panel', '.report-cpi']
      .map(selector => document.querySelector(selector)!);
    return ordered.slice(1).every((node, index) => Boolean(ordered[index]!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
  })).toBe(true);
  for (const [width, theme] of [[320, 'dark'], [1280, 'light']] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    expect((await chart.boundingBox())!.y).toBeLessThan((await exportHeading.boundingBox())!.y);
    expect((await exportHeading.boundingBox())!.y).toBeLessThan((await cpi.boundingBox())!.y);
    expect((await cpi.boundingBox())!.y).toBeLessThan((await hicp.boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await expect(cpi.locator('..')).not.toHaveAttribute('open', '');
  await expect(hicp.locator('..')).not.toHaveAttribute('open', '');
  await cpi.press('Enter');
  const category = page.getByRole('combobox', { name: 'Categoría de gasto' });
  await category.selectOption({ index: 1 });
  const draft = await category.inputValue();
  const consent = page.getByRole('checkbox', { name: /autorizo esta consulta al INE/ });
  await expect(consent).not.toBeChecked();

  await page.getByRole('link', { name: 'Ir a exportar', exact: true }).press('Enter');
  await expect(exportHeading).toBeFocused();
  await page.getByRole('button', { name: 'Preparar exportación del informe' }).press('Enter');
  const preview = page.getByRole('region', { name: 'Previsualización de exportación del informe' });
  await preview.getByRole('button', { name: 'Cancelar' }).press('Enter');
  await expect(category).toHaveValue(draft);
  await expect(consent).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Consultar IPC y comparar' })).toBeDisabled();
  expect(externalQueries).toEqual([]);
});
