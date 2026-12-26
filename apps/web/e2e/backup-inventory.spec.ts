import { expect, test, type Page } from '@playwright/test';

const fixture = process.env.PB_BACKUP_TEST_API ?? 'http://127.0.0.1:3000';
const label = 'personal-budget-20261226T120000Z-12345678-1234-4234-8234-123456789abc.tar.gz.enc';
const entry = { label, sizeBytes: 1234567, modifiedAt: '2026-12-26T12:15:00.000Z', checksum: 'present', verification: 'not_verified' };
const data = { availability: 'available', complete: true, totalRecognized: 1, otherCandidateCount: 0, entries: [entry], key: 'present_structurally', operation: 'not_available_from_web' };
const empty = { ...data, totalRecognized: 0, entries: [], key: 'missing' };
const unavailable = { ...empty, availability: 'unavailable', complete: false, totalRecognized: null, otherCandidateCount: null, key: 'unknown' };
async function setup(page: Page, response: unknown = data) {
  const writes: string[] = []; let scans = 0; let snapshot = 'c'.repeat(64); let reply = response; let status = 200;
  let hold: Promise<void> | undefined;
  await page.route('**/*', route => {
    if (new URL(route.request().url()).hostname !== '127.0.0.1' || route.request().method() !== 'GET') { writes.push(route.request().url()); return route.abort(); }
    return route.fallback();
  });
  await page.route('**/api/v1/budgets', route => route.fulfill({ json: { data: [{ key: 'a'.repeat(64), name: 'Presupuesto ficticio', active: true }], movementContext: snapshot } }));
  await page.route('**/api/v1/backups/status', async route => { scans++; expect(route.request().method()).toBe('GET'); expect(new URL(route.request().url()).search).toBe(''); await hold; await route.fulfill({ status, json: { data: reply } }).catch(() => undefined); });
  await page.goto('/settings');
  const card = page.getByRole('article', { name: 'Copias de seguridad y restauración' });
  const check = card.getByRole('button', { name: 'Comprobar copias locales' });
  return { card, check, writes, scans: () => scans, reply: (value: unknown, code = 200) => { reply = value; status = code; }, changeContext: () => { snapshot = 'd'.repeat(64); }, hold: () => { let release!: () => void; hold = new Promise<void>(resolve => { release = resolve; }); return release; } };
}
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });
for (const [width, theme] of [[320, 'light'], [320, 'dark'], [768, 'light'], [768, 'dark'], [1280, 'light'], [1280, 'dark']] as const) {
  test(`structural inventory is explicit and readable at ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const { card, check, scans, writes } = await setup(page);
    await expect(check).toBeVisible(); expect(scans()).toBe(0);
    expect((await check.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await check.press('Enter'); await expect(card.getByText(label, { exact: true })).toBeVisible();
    await expect(card.getByText('1 copia reconocida', { exact: true })).toBeVisible();
    await expect(card.getByText('Comprobante presente', { exact: true })).toBeVisible();
    await expect(card.getByText('Modificación', { exact: true })).toBeVisible();
    await expect(card.getByText('Contenido sin verificar', { exact: true })).toBeVisible();
    await expect(card.getByText('Archivo de clave presente', { exact: true })).toBeVisible();
    await expect(check).toBeFocused(); await expect(card.getByText(/no el contenido, la validez de la clave ni la compatibilidad/u)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(scans()).toBe(1); expect(writes).toEqual([]);
  });
}
test('empty, unavailable, partial and malformed replies never imply verified backups', async ({ page }) => {
  const { card, check, reply, writes } = await setup(page, empty);
  await check.press('Enter'); await expect(card.getByText('No se encontraron copias reconocidas.', { exact: true })).toBeVisible(); await expect(card.getByText('Archivo de clave no encontrado', { exact: true })).toBeVisible();
  reply(unavailable); await check.press('Enter'); await expect(card.getByText('Inventario no disponible', { exact: true })).toBeVisible(); await expect(card.getByText('No se encontraron copias reconocidas.', { exact: true })).toHaveCount(0);
  reply({ ...data, complete: false, totalRecognized: null, otherCandidateCount: null, entries: [{ ...entry, checksum: 'unsafe' }], key: 'unsafe' }); await check.press('Enter');
  await expect(card.getByText('Inventario parcial', { exact: true })).toBeVisible(); await expect(card.getByText('Comprobante no apto para comprobar', { exact: true })).toBeVisible(); await expect(card.getByText('Archivo de clave no apto para comprobar', { exact: true })).toBeVisible();
  reply({ ...data, entries: [{ ...entry, label: '/private/unsafe.tar.gz.enc' }] }); await check.press('Enter'); await expect(card.getByText('No se pudo comprobar el inventario.', { exact: true })).toBeVisible(); await expect(card.getByText(/unsafe.tar.gz.enc/)).toHaveCount(0); await expect(card.getByText(label, { exact: true })).toHaveCount(0);
  reply({}, 503); await check.press('Enter'); await expect(card.getByText('No se pudo comprobar el inventario.', { exact: true })).toBeVisible();
  reply(data); await check.press('Enter'); await expect(card.getByText(label, { exact: true })).toBeVisible(); expect(writes).toEqual([]);
});
test('held refresh is single-flight, clears old entries and rejects stale budget context', async ({ page }) => {
  const { card, check, scans, writes, hold, changeContext } = await setup(page);
  await check.press('Enter'); await expect(card.getByText(label, { exact: true })).toBeVisible();
  const release = hold(); await check.press('Enter'); await expect(check).toHaveAttribute('aria-disabled', 'true'); await expect(card.getByText(label, { exact: true })).toHaveCount(0);
  await expect.poll(scans).toBe(2); await check.press('Enter'); expect(scans()).toBe(2);
  changeContext(); release(); await expect(card.getByText(/El presupuesto activo ha cambiado/u)).toBeVisible(); await expect(card.getByText(label, { exact: true })).toHaveCount(0); expect(writes).toEqual([]);
});


test('rejects inconsistent or untrusted metadata and never renders raw unexpected fields', async ({ page }) => {
  const { card, check, reply, writes } = await setup(page);
  for (const malformed of [
    { ...data, entries: [{ ...entry, modifiedAt: '2026-02-31T12:15:00.000Z' }] },
    { ...data, entries: [{ ...entry, verification: 'verified' }] },
    { ...data, entries: [{ ...entry, sizeBytes: 0 }] },
    { ...data, entries: [{ ...entry, checksum: 'unsafe' }] },
    { ...data, entries: [entry, entry], totalRecognized: 2 },
    { ...data, totalRecognized: 2 },
    { ...data, key: 'unsafe' },
    { ...data, rawPath: '/private/not-for-display' },
    { ...unavailable, totalRecognized: 0 },
  ]) {
    reply(malformed); await check.press('Enter'); await expect(check).toHaveAttribute('aria-disabled', 'false');
    await expect(card.getByText('No se pudo comprobar el inventario.', { exact: true })).toBeVisible();
    await expect(card.getByText(label, { exact: true })).toHaveCount(0); await expect(card.getByText(/not-for-display/)).toHaveCount(0);
  }
  expect(writes).toEqual([]);
});
test('navigation abandons a pending read and keeps focus on its new destination', async ({ page }) => {
  const { card, check, scans, hold, writes } = await setup(page);
  const release = hold(); await check.press('Enter'); await expect.poll(scans).toBe(1);
  await page.getByRole('link', { name: 'Abrir Movimientos', exact: true }).click();
  await expect(page).toHaveURL(/\/movements$/u); release(); await expect(card).toHaveCount(0); expect(writes).toEqual([]);
});
test('missing confirmed active budget prevents even the read-only inventory request', async ({ page }) => {
  const { card, check, scans, writes } = await setup(page);
  await page.route('**/api/v1/budgets', route => route.fulfill({ json: { data: [{ key: 'a'.repeat(64), name: 'Presupuesto ficticio', active: true }] } }));
  await page.reload(); await expect(check).toHaveAttribute('aria-disabled', 'true'); await check.press('Enter');
  await expect(card.getByText(/Selecciona o comprueba el presupuesto activo/)).toBeVisible(); expect(scans()).toBe(0); expect(writes).toEqual([]);
});
