import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('estimates hypothetical monthly income without saving or changing financial data', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/planning');
  const panel = page.locator('#planning-extra-income');
  await panel.getByText('Simular ingresos extra', { exact: true }).press('Enter');
  const button = panel.getByRole('button', { name: 'Estimar sin guardar' });
  const price = panel.getByLabel('Precio por venta (€)');
  const sales = panel.getByLabel('Ventas al mes');
  const result = panel.getByRole('heading', { name: 'Estimación antes de impuestos' });
  const hours = panel.getByLabel('Horas de dedicación en un mes típico (opcional)');
  await expect(button).toBeDisabled();
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.method() + ' ' + request.url());
  });
  await price.fill('12,345');
  await button.press('Enter');
  await expect(price).toBeFocused();
  await expect(price).toHaveAttribute('aria-invalid', 'true');
  await expect(result).toHaveCount(0);

  await price.fill('0');
  await sales.fill('4');
  await expect(hours).toHaveAccessibleDescription(/preparación, ventas, entrega y gestión/u);
  await hours.fill('745');
  await button.press('Enter');
  await expect(hours).toBeFocused();
  await expect(hours).toHaveAttribute('aria-invalid', 'true');
  await expect(hours).toHaveAccessibleDescription(/horas enteras de 0 a 744/u);
  await hours.fill('0');
  await button.press('Enter');
  await expect(result).toBeFocused();
  await expect(panel.getByText('Faltan datos', { exact: true })).toHaveCount(3);
  await expect(panel.getByText(/^0,00\s*€$/u)).toBeVisible();
  await expect(panel.getByText('Resultado por hora', { exact: true }).locator('+ dd')).toContainText('Sin estimar');

  await price.fill('12,50');
  await expect(result).toHaveCount(0);
  await panel.getByLabel('Coste por venta (€)').fill('2,75');
  await panel.getByLabel('Costes fijos al mes (€)').fill('2,50');
  await panel.getByLabel('Coste inicial, una sola vez (€)').fill('50');
  await button.press('Enter');
  await expect(result).toBeFocused();
  await expect(panel.getByText(/^9,75\s*€$/u)).toBeVisible();
  await expect(panel.getByText("Ventas para cubrir el primer mes").locator("+ dd")).toHaveText("6");
  await expect(panel.getByText(/^36,50\s*€$/u)).toBeVisible();
  await expect(panel.getByText(/^-13,50\s*€$/u)).toBeVisible();
  for (const theme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  expect(writes).toEqual([]);

  await page.reload();
  await panel.getByText('Simular ingresos extra', { exact: true }).press('Enter');
  await expect(price).toHaveValue('');
  await expect(result).toHaveCount(0);
});

test('compares isolated ideas without counting unknown costs as zero or retaining edited estimates', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/planning');
  const panel = page.locator('#planning-extra-income');
  await panel.getByText('Simular ingresos extra', { exact: true }).press('Enter');
  const select = panel.getByLabel('Idea que estás editando');
  const name = panel.getByLabel('Nombre de la idea (opcional)');
  const add = panel.getByRole('button', { name: 'Añadir idea' });
  const price = panel.getByLabel('Precio por venta (€)');
  const sales = panel.getByLabel('Ventas al mes');
  const compare = panel.getByRole('region', { name: 'Comparación de ideas' });
  const estimate = panel.getByRole('button', { name: 'Estimar sin guardar' });
  const hours = panel.getByLabel('Horas de dedicación en un mes típico (opcional)');
  const traffic: string[] = [];
  const originalUrl = page.url();
  const storage = () => page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
  const initialStorage = await storage();
  page.on('request', (request) => { if (!request.url().startsWith('data:')) traffic.push(request.url()); });

  const longName = 'Encuadernación'.repeat(5);
  await name.fill(longName);
  await price.fill('20');
  await sales.fill('3');
  await panel.getByLabel('Coste por venta (€)').fill('10');
  await panel.getByLabel('Costes fijos al mes (€)').fill('0');
  await panel.getByLabel('Coste inicial, una sola vez (€)').fill('50');
  await hours.fill('4');
  await estimate.press('Enter');

  await add.press('Enter');
  await expect(name).toBeFocused();
  await expect(price).toHaveValue('');
  await expect(hours).toHaveValue('');
  await expect(compare.getByText('Aún sin estimar')).toBeVisible();
  await name.fill('Clases');
  await price.fill('10');
  await sales.fill('6');
  await estimate.press('Enter');
  await expect(compare.getByText(/^60,00\s*€$/u)).toHaveCount(2);
  await expect(compare.getByText(/^30,00\s*€$/u)).toHaveCount(2);
  await expect(compare.getByText(/^-20,00\s*€$/u)).toBeVisible();
  await expect(compare.getByText('Faltan datos', { exact: true })).toHaveCount(3);
  const perHour = compare.getByText('Resultado por hora', { exact: true }).locator('+ dd');
  await expect(perHour.nth(0)).toHaveText(/^7,50\s*€\/h$/u);
  await expect(perHour.nth(1)).toHaveText('Sin estimar');
  await panel.getByLabel('Coste por venta (€)').fill('7');
  await panel.getByLabel('Costes fijos al mes (€)').fill('0');
  await hours.fill('1');
  await estimate.press('Enter');
  await expect(perHour.nth(0)).toHaveText(/^7,50\s*€\/h$/u);
  await expect(perHour.nth(1)).toHaveText(/^18,00\s*€\/h$/u);

  for (const theme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await select.press('Home');
  await expect(name).toHaveValue(longName);
  await expect(price).toHaveValue('20');
  await expect(hours).toHaveValue('4');
  await expect(select).toBeFocused();
  await hours.fill('5');
  await expect(compare.getByText(/^7,50\s*€\/h$/u)).toHaveCount(0);
  await expect(compare.getByText(/^-20,00\s*€$/u)).toHaveCount(0);
  await expect(compare.getByText('Aún sin estimar')).toBeVisible();

  for (let index = 0; index < 3; index += 1) await add.press('Enter');
  await expect(add).toBeDisabled();
  await expect(panel.getByRole('status')).toHaveText(/5 de 5 ideas/);
  const remove = panel.getByRole('button', { name: 'Quitar esta idea' });
  await remove.press('Enter');
  const keep = panel.getByRole('button', { name: 'Conservar idea' });
  await expect(keep).toBeFocused();
  await keep.press('Enter');
  await expect(remove).toBeFocused();
  await expect(add).toBeDisabled();
  await remove.press('Enter');
  await panel.getByRole('button', { name: 'Confirmar que quiero quitarla' }).press('Enter');
  await expect(select).toBeFocused();
  await expect(add).toBeEnabled();
  await expect(panel.getByRole('status')).toHaveText(/4 de 5 ideas/);
  await expect(compare.getByRole('heading', { name: 'Idea 2: Clases' })).toBeVisible();
  expect(page.url()).toBe(originalUrl);
  expect(await storage()).toBe(initialStorage);
  expect(traffic).toEqual([]);

  await page.reload();
  await panel.getByText('Simular ingresos extra', { exact: true }).press('Enter');
  await expect(panel.getByRole('status')).toHaveText(/1 de 5 ideas/);
  await expect(name).toHaveValue('');
  await expect(compare).toHaveCount(0);
});

test('the Assistant opens income planning by keyboard without estimating or writing', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const actions: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:/u.test(url.protocol) && (url.hostname !== '127.0.0.1' ||
        (url.pathname.startsWith('/api/v1/') && request.method() !== 'GET'))) actions.push(url.pathname);
  });
  await page.goto('/assistant');
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
  await page.getByText('Planificar mi dinero', { exact: true }).press('Enter');
  await page.getByRole('link', { name: 'Explorar ingresos extra', exact: true }).press('Enter');
  const task = page.getByRole('region', { name: 'Explorar ingresos extra' });
  await expect(task.getByRole('heading', { name: 'Explorar ingresos extra' })).toBeFocused();
  await expect(task).toContainText('un dato pendiente no cuenta como cero');
  for (const theme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await task.getByRole('link', { name: 'Abrir simulador de ingresos' }).press('Enter');
  await expect(page).toHaveURL(/\/planning#planning-extra-income$/u);
  const panel = page.locator('#planning-extra-income');
  const summary = panel.getByText('Simular ingresos extra', { exact: true });
  await expect(summary).toBeFocused();
  await expect(summary).toBeInViewport();
  await expect(panel.getByLabel('Precio por venta (€)')).toHaveValue('');
  await expect(panel.getByRole('button', { name: 'Estimar sin guardar' })).toBeDisabled();
  await expect(panel.getByRole('heading', { name: 'Estimación antes de impuestos' })).toHaveCount(0);

  await page.goto('/planning');
  await expect(page.locator('#planning-extra-income')).not.toHaveAttribute('open', '');
  expect(actions).toEqual([]);
});

test('downloads every draft only on explicit action and describes the private contents', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/planning');
  const panel = page.locator('#planning-extra-income');
  await panel.getByText('Simular ingresos extra', { exact: true }).press('Enter');
  const transfers: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== new URL(page.url()).origin || request.method() !== 'GET') transfers.push(request.url());
  });
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await panel.getByLabel('Nombre de la idea (opcional)').fill('Idea sintética A');
  await panel.getByText('Recursos, demanda y riesgos de esta idea', { exact: true }).press('Enter');
  await panel.getByLabel('Hipótesis pendientes de validar').fill('Hipótesis de ejemplo');
  await panel.getByRole('button', { name: 'Añadir idea' }).press('Enter');
  await panel.getByLabel('Nombre de la idea (opcional)').fill('Idea sintética B');
  const button = panel.getByRole('button', { name: 'Descargar ideas y supuestos' });
  await expect(button).toHaveAccessibleDescription(/notas privadas de todas las ideas en texto sin cifrar/u);
  expect(downloads).toBe(0);
  const [download] = await Promise.all([page.waitForEvent('download'), button.press('Enter')]);
  const data = JSON.parse(await readFile(await download.path(), 'utf8'));
  expect(data.ideas).toMatchObject([
    { name: 'Idea sintética A', assessment: { hypothesis: 'Hipótesis de ejemplo' } },
    { name: 'Idea sintética B', assessment: {} },
  ]);
  expect(transfers).toEqual([]);
  expect(downloads).toBe(1);
});

test('shows sales thresholds in the focused result without requiring a sales forecast', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/planning');
  const panel = page.locator('#planning-extra-income');
  await panel.getByText('Simular ingresos extra', { exact: true }).press('Enter');
  await panel.getByLabel('Precio por venta (€)').fill('20');
  await panel.getByLabel('Coste por venta (€)').fill('5');
  await panel.getByLabel('Costes fijos al mes (€)').fill('80');
  await panel.getByLabel('Coste inicial, una sola vez (€)').fill('45');
  await expect(panel.getByLabel('Ventas al mes')).toHaveValue('');
  await panel.getByRole('button', { name: 'Estimar sin guardar' }).press('Enter');

  const result = panel.getByRole('region', { name: 'Estimación antes de impuestos' });
  await expect(result.getByRole('heading', { level: 3 })).toBeFocused();
  await expect(result.getByRole('heading', { name: 'Ventas mínimas para cubrir costes', level: 4 })).toBeVisible();
  await expect(result.getByText('Ventas para cubrir costes mensuales', { exact: true }).locator('+ dd')).toHaveText('6');
  await expect(result.getByText('Ventas para cubrir el primer mes', { exact: true }).locator('+ dd')).toHaveText('9');
  await expect(result.getByText(/Divide los costes fijos por el margen positivo/u)).toBeVisible();
  await expect(result.getByText('Faltan datos', { exact: true }).first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
