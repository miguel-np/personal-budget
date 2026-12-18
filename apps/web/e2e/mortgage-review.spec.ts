import { expect, test } from '@playwright/test';

test('manual mortgage reviews keep dates distinct and clear results on edit', async ({ request, page }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 900 });
  const calls: unknown[] = [];
  await page.route('**/api/v1/planning/mortgage-reviews', route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: {
      paymentDeltaMinor: 11101, euriborDelta: 3842, nominalDelta: 3642, spreadDelta: -200,
    } } });
  });
  await page.goto('/planning');
  await page.getByText('Comparar dos revisiones hipotecarias').click();
  const first = { referenceMonth: '2021-01', published: '2021-02-02', review: '2021-03-01',
    euribor: '-0,505', nominal: '0,495', spread: '1', payment: '500.09' };
  const last = { referenceMonth: '2023-01', published: '2023-02-02', review: '2023-03-01',
    euribor: '3.337', nominal: '4.137', spread: '0.8', payment: '611,10' };
  for (const [prefix, point] of Object.entries({ first, last })) {
    for (const [key, value] of Object.entries(point)) await page.locator('input[name="' + prefix + key + '"]').fill(value);
  }
  expect(calls).toEqual([]);
  await page.getByRole('button', { name: 'Comparar en local' }).click();
  const result = page.getByText(/Cuota observada · 111,01/);
  await expect(result).toBeVisible();
  expect(calls).toEqual([{ first, last }]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.locator('input[name="lastpayment"]').fill('600');
  await expect(result).toHaveCount(0);
  await page.getByRole('button', { name: 'Borrar revisiones' }).click();
  await expect(page.locator('input[name="firstpayment"]')).toHaveValue('');
});
