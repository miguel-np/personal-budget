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
  await page.getByText('Comparar inflación histórica entre países').click();
  await expect(page.getByText(/no muestra inflación actual/)).toBeVisible();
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
  await expect(page.getByText('Sin dato utilizable para este mes')).toBeVisible();
  await expect(page.getByText('0 % (provisional)', { exact: false })).toBeVisible();
  await page.getByLabel('Francia', { exact: true }).check();
  await expect(page.getByText(/Sin comparación conjunta/)).toHaveCount(0);
  expect(calls).toHaveLength(1);
});

test('distinguishes an unreachable series from an unverified copy', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 800 });
  await page.route('**/api/v1/reports/hicp', route => route.fulfill({ json: { data: {
    month: '2025-12', comparable: false, rows: [
      { country: 'PT', value: null, status: 'unavailable' },
      { country: 'ES', value: null, status: 'stale' },
    ],
  } } }));
  await page.goto('/reports');
  await page.getByText('Comparar inflación histórica entre países', { exact: true }).press('Enter');
  await page.getByLabel('Mes histórico').fill('2025-12');
  await page.getByLabel('Portugal', { exact: true }).check();
  await page.getByLabel('España', { exact: true }).check();
  await page.getByRole('button', { name: /Autorizar esta consulta a Eurostat/ }).press('Enter');
  await expect(page.getByText('No se pudo consultar la serie')).toBeVisible();
  await expect(page.getByText('Copia sin revalidar; no se usa')).toBeVisible();
  await expect(page.getByText('Sin dato utilizable para este mes')).toHaveCount(0);
});

test('does not present a different month or country as the requested comparison', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.route('**/api/v1/reports/hicp', route => route.fulfill({ json: { data: {
    month: '2025-10', comparable: true, rows: [
      { country: 'PT', value: 34, status: 'available' },
      { country: 'FR', value: 56, status: 'available' },
    ],
  } } }));
  await page.goto('/reports');
  await page.getByText('Comparar inflación histórica entre países').click();
  await page.getByLabel('Mes histórico').fill('2025-12');
  await page.getByLabel('Portugal', { exact: true }).check();
  await page.getByLabel('España', { exact: true }).check();
  await page.getByRole('button', { name: /Autorizar esta consulta a Eurostat/ }).click();
  await expect(page.getByText('Consulta no disponible.')).toBeVisible();
  await expect(page.getByText(/IPCA general · 2025-10/)).toHaveCount(0);
});
