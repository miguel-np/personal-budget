import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('the assistant shortcut focuses the existing composer without sending a consultation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.goto('/assistant');
  const shortcut = page.locator('.assistant-entry > a');
  await expect(shortcut).toHaveAccessibleName('Hacer una pregunta');
  await shortcut.press('Enter');
  await expect(page.getByRole('heading', { name: 'Preparar una consulta' })).toBeFocused();
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('the priority index counts only current findings and jumps to a matching heading', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/intelligence');
  const index = page.getByRole('region', { name: 'Prioridades en esta página' });
  await expect(index).toBeVisible();
  const first = index.getByRole('link').first();
  const target = await first.getAttribute('href');
  expect(target).toMatch(/^#finding-heading-\d+$/u);
  await first.press('Enter');
  await expect(page.locator(target!)).toBeFocused();
  const cards = page.locator('.intelligence-card');
  const counts = await index.locator('li strong').allTextContents();
  expect(counts.reduce((sum, count) => sum + Number(count), 0)).toEqual(await cards.count());
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('opening filters keeps the search and toggle aligned and leaves space for the fields', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/movements');
  const toggle = page.locator('.movement-filter-details > summary');
  const search = page.getByRole('searchbox', { name: 'Buscar', exact: true });
  await expect(toggle).toBeVisible();
  const before = (await toggle.boundingBox())!;
  await toggle.press('Enter');
  const options = page.getByRole('group', { name: 'Filtros de esta lista' });
  await expect(options).toBeVisible();
  const after = (await toggle.boundingBox())!;
  expect(Math.abs(after.y - before.y)).toBeLessThan(2);
  expect(Math.abs(after.y - (await search.boundingBox())!.y)).toBeLessThan(2);
  await expect.poll(async () => (await options.boundingBox())!.width).toBeGreaterThan((await search.boundingBox())!.width);
  await toggle.press('Space');
  await expect(options).toBeHidden();
  await expect(toggle).toBeFocused();
});
