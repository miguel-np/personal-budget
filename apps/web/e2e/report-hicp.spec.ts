import { expect, test } from '@playwright/test';

test('only sends confirmed selections and clears incomplete comparisons on edit', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  const calls: unknown[] = [];
  await page.route('**/api/v1/reports/hicp', route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { month: '2025-01', comparable: false, rows: [
      { country: 'PT', value: null, status: 'missing', latest: '2024-12', downloadedAt: '2025-02-01' },
      { country: 'ES', value: 0, status: 'available', revision: 'provisional' },
    ] } } });
  });
  await page.goto('/reports');
  await page.getByText('Comparar precios entre países con Eurostat').click();
  await page.getByLabel('Mes histórico').fill('2025-01');
  await page.getByLabel('Portugal', { exact: true }).check();
  const button = page.getByRole('button', { name: /Autorizar esta consulta a Eurostat/ });
  await expect(button).toBeDisabled();
  await page.getByLabel('España', { exact: true }).check();
  expect(calls).toEqual([]);
  await button.click();
  await expect(page.getByText(/Sin comparación conjunta/)).toBeVisible();
  expect(calls).toEqual([{ month: '2025-01', countries: ['PT', 'ES'], confirmed: true }]);
  await expect(page.getByText(/Último mes utilizable de la ventana · 2024-12/)).toBeVisible();
  await page.getByLabel('Francia', { exact: true }).check();
  await expect(page.getByText(/Sin comparación conjunta/)).toHaveCount(0);
  expect(calls).toHaveLength(1);
});
