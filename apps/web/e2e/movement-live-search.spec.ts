import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const transactions = '/api/v1/transactions';

test.use({ timezoneId: 'UTC' });

test('Movimientos keeps keyboard focus and replaces results only after the current search returns', async ({ request, page }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  const { fixtureTime } = await reset.json() as { fixtureTime: string };
  await page.clock.setFixedTime(new Date(fixtureTime));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });

  const firstSearch = Promise.withResolvers<void>();
  const firstResponseReady = Promise.withResolvers<void>();
  const firstReleased = Promise.withResolvers<void>();
  const stalePayee = 'Fila de la búsqueda anterior';
  const finalSearch = Promise.withResolvers<void>();
  const writes: string[] = [];
  page.on('request', (entry) => {
    if (new URL(entry.url()).pathname.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method());
  });
  await page.route(/\/api\/v1\/transactions\?/, async (route) => {
    const url = new URL(route.request().url());
    const search = url.searchParams.get('search');
    if (search === 's') {
      const fixtureResponse = await route.fetch();
      const payload = await fixtureResponse.json();
      firstResponseReady.resolve();
      await firstSearch.promise;
      // Try to deliver an identifiable old response after the current result. The browser may already have canceled it.
      await route.fulfill({ json: { ...payload, data: [{ ...payload.data[0], payee_name: stalePayee }] } })
        .catch(() => undefined).finally(firstReleased.resolve);
      return;
    }
    if (search === 'super') await finalSearch.promise;
    await route.continue();
  });
  await page.goto('/movements');
  const section = page.getByRole('region', { name: 'Transacciones' });
  const result = section.getByText('Supermercado sintético', { exact: true });
  const input = section.getByRole('searchbox', { name: 'Buscar' });
  const inputTop = () => input.evaluate((element) => element.getBoundingClientRect().top + window.scrollY);
  await expect(result).toBeVisible();

  const first = page.waitForRequest((entry) => {
    const url = new URL(entry.url());
    return entry.method() === 'GET' && url.pathname === transactions && url.searchParams.get('search') === 's';
  });
  try {
    await input.focus();
    const initialTop = await inputTop();
    await page.keyboard.type('s');
    const firstQuery = new URL((await first).url()).searchParams;
    await firstResponseReady.promise;
    await expect(section.getByText('Actualizando movimientos…', { exact: true })).toBeVisible();
    await expect(input).toBeFocused();
    expect(Math.abs(await inputTop() - initialTop)).toBeLessThanOrEqual(1);
    await expect(result).toHaveCount(0);
    await expect(section.getByText(/\d+ resultados/)).toHaveCount(0);
    await expect(section.getByRole('button', { name: 'Importar un extracto' })).toHaveCount(0);

    // Page keyboard events do not refocus a remounted input for each key.
    const final = page.waitForRequest((entry) => {
      const url = new URL(entry.url());
      return entry.method() === 'GET' && url.pathname === transactions && url.searchParams.get('search') === 'super';
    });
    await page.keyboard.type('uper');
    const finalQuery = new URL((await final).url()).searchParams;
    expect(finalQuery.get('startDate')).toBe(firstQuery.get('startDate'));
    expect(finalQuery.get('endDate')).toBe(firstQuery.get('endDate'));
    expect(finalQuery.get('offset')).toBe('0');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('super');
    await expect(result).toHaveCount(0);
    finalSearch.resolve();
    await expect(result).toBeVisible();
    firstSearch.resolve();
    await firstReleased.promise;
    await expect(result).toBeVisible();
    await expect(section.getByText(stalePayee, { exact: true })).toHaveCount(0);
    await expect(section.getByText('Ingreso sintético', { exact: true })).toHaveCount(0);
    await expect(section.getByText('Actualizando movimientos…', { exact: true })).toHaveCount(0);
    await expect(input).toBeFocused();
    expect(Math.abs(await inputTop() - initialTop)).toBeLessThanOrEqual(1);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    expect(writes).toEqual([]);
  } finally {
    firstSearch.resolve();
    finalSearch.resolve();
  }
});
