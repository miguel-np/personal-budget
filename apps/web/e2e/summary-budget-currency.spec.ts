import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const overName = 'Límite sintético superado';
const nearName = 'Límite sintético próximo';

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

async function routeBudgetLimits(page: Page, nativeCurrency?: unknown) {
  await page.route(url => /^\/api\/v1\/budgets\/\d{4}-\d{2}$/u.test(url.pathname), async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    if (nativeCurrency === undefined) delete payload.data.currency;
    else payload.data.currency = nativeCurrency;
    const base = payload.data.categories[0];
    payload.data.categories = [
      { ...base, categoryId: 'native-over', categoryName: overName, budgetedMinor: 20_000, spentMinor: 25_000,
        availableMinor: -5_000, percentUsed: 125, netSpentMinor: 25_000, netPercentUsed: 125 },
      { ...base, categoryId: 'native-near', categoryName: nearName, budgetedMinor: 50_000, spentMinor: 45_000,
        availableMinor: 5_000, percentUsed: 90, netSpentMinor: 45_000, netPercentUsed: 90 },
    ];
    await route.fulfill({ response, json: payload });
  });
}

test('summary budget alerts keep the confirmed budget currency when the analysis currency changes', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 850 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await routeBudgetLimits(page, 'EUR');
  await page.goto('/settings');
  await page.getByLabel('Divisa de análisis (código ISO de 3 letras)').fill('GBP');
  await page.locator('.currency-settings').getByRole('button', { name: 'Guardar preferencias', exact: true }).click();
  await expect(page.locator('.currency-settings').getByRole('status')).toContainText('Preferencias monetarias guardadas localmente.');
  const writes: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.goto('/');
  await expect(page.getByRole('article', { name: 'Balance del periodo' }).locator('.summary-lead-flow')).toContainText(/GBP|£/u);
  const card = page.getByRole('article', { name: 'Límites que requieren atención' });
  const over = card.locator('.signal-alert').filter({ hasText: overName });
  const near = card.locator('.signal-alert').filter({ hasText: nearName });
  await expect(over).toContainText('125 % usado');
  await expect(near).toContainText('90 % usado');
  await expect(over.locator('.signal-alert-values strong')).toHaveText(/250,00\s*€/u);
  await expect(over).toContainText(/Saldo de categoría: [-−]50,00\s*€/u);
  await expect(near.locator('.signal-alert-values strong')).toHaveText(/450,00\s*€/u);
  await expect(near).toContainText(/Disponible: 50,00\s*€/u);
  await expect(card).not.toContainText(/GBP|£/u);
  await expect(card).toContainText('Divisa del presupuesto: EUR');
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

for (const [label, nativeCurrency] of [['missing', undefined], ['malformed', 'not-a-currency'], ['null', null], ['unknown marker', 'XXX']] as const) {
  test('summary budget alerts do not guess a currency when the budget response is ' + label, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await routeBudgetLimits(page, nativeCurrency);
    await page.route('**/api/v1/preferences/currency', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const payload = await response.json();
      payload.data.displayCurrency = 'GBP';
      // A separate preference may have a valid budget currency, but it does not identify this money response.
      payload.data.budgetCurrency = 'EUR';
      await route.fulfill({ response, json: payload });
    });
    await page.goto('/');
    const card = page.getByRole('article', { name: 'Límites que requieren atención' });
    await expect(card.locator('.signal-alert').filter({ hasText: overName })).toContainText('125 % usado');
    await expect(card.locator('.signal-alert').filter({ hasText: nearName })).toContainText('90 % usado');
    await expect(card).toContainText('Divisa del presupuesto no disponible');
    await expect(card).not.toContainText(/250,00|450,00|50,00|GBP|£|€/u);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  });
}

for (const [nativeCurrency, spent, excess] of [
  ['KWD', /250,00\s*KWD/u, /[-−]50,00\s*KWD/u],
  ['JPY', /250(?:,00)?\s*(?:JPY|¥)/u, /[-−]50(?:,00)?\s*(?:JPY|¥)/u],
] as const) {
  test('summary keeps the ledger scale for budget alerts in ' + nativeCurrency, async ({ page }) => {
    await routeBudgetLimits(page, nativeCurrency);
    await page.goto('/');
    const card = page.getByRole('article', { name: 'Límites que requieren atención' });
    const over = card.locator('.signal-alert').filter({ hasText: overName });
    await expect(over.locator('.signal-alert-values strong')).toHaveText(spent);
    await expect(over).toContainText(excess);
    await expect(over).toContainText('125 % usado');
    await expect(card).toContainText('Divisa del presupuesto: ' + nativeCurrency);
  });
}
