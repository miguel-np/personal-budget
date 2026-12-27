import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const a = 'a'.repeat(64), b = 'b'.repeat(64);
const prefix = 'personal-budget:manual-category-preference:v1:';
const all = ['', 'synthetic-food', 'synthetic-restaurants', 'synthetic-income'];

function manual(page: Page) {
  const section = page.getByRole('region', { name: 'Registro e importación de movimientos' });
  const form = section.locator('form.tool-panel').filter({ has: page.getByRole('heading', { name: 'Registrar movimiento' }) });
  return { section, form, select: form.getByLabel('Categoría', { exact: true }),
    configure: form.getByRole('button', { name: 'Configurar categorías frecuentes' }) };
}

async function setup(page: Page) {
  let key = a;
  const writes: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/v1/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
      writes.push(request.method() + ' ' + new URL(request.url()).pathname);
    }
  });
  await page.route(url => url.pathname === '/api/v1/budgets', route => route.fulfill({ json: {
    data: [{ key: a, name: 'Presupuesto habitual', active: key === a }, { key: b, name: 'Presupuesto alternativo', active: key === b }],
    movementContext: key === a ? 'c'.repeat(64) : 'd'.repeat(64),
  } }));
  return {
    writes,
    async open(next = a) {
      key = next;
      await page.goto('/movements');
      const m = manual(page);
      await m.section.getByRole('button', { name: 'Añadir un movimiento' }).press('Enter');
      await expect(m.form).toBeVisible();
      return m;
    },
  };
}

async function values(page: Page) {
  return manual(page).select.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
}

async function configure(page: Page) {
  const m = manual(page);
  await m.configure.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Categorías frecuentes' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

for (const width of [320, 768, 1280]) for (const theme of ['light', 'dark'] as const) {
  test('explicit frequent category choice, all options and unchanged movement selection: ' + width + ' ' + theme, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const f = await setup(page); const m = await f.open();
    expect(await values(page)).toEqual(all);
    await m.select.selectOption('synthetic-food');
    const dialog = await configure(page);
    const search = dialog.getByRole('searchbox', { name: 'Buscar categorías' });
    await expect(search).toBeFocused();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect((await dialog.getByRole('button', { name: 'Guardar categorías frecuentes' }).boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await search.fill('restaurantes');
    await dialog.getByRole('checkbox', { name: 'Restaurantes sintéticos' }).check();
    await dialog.getByRole('button', { name: 'Guardar categorías frecuentes' }).press('Enter');
    await expect(dialog).not.toBeVisible();
    await expect(m.configure).toBeFocused();
    await expect(m.select).toHaveValue('synthetic-food');
    expect(await values(page)).toEqual(['', 'synthetic-food', 'synthetic-restaurants']);
    await m.form.getByRole('button', { name: /Mostrar todas las categorías/u }).press('Enter');
    expect(await values(page)).toEqual(all);
    await m.select.selectOption('synthetic-income');
    await m.form.getByRole('button', { name: /Ver categorías frecuentes/u }).press('Enter');
    await expect(m.select).toHaveValue('synthetic-income');
    expect(await values(page)).toEqual(['', 'synthetic-restaurants', 'synthetic-income']);
    await m.select.selectOption('synthetic-restaurants');
    expect(await values(page)).toEqual(['', 'synthetic-restaurants']);
    expect((await m.configure.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(f.writes).toEqual([]);
  });
}

test('remembers only this budget, discards unconfirmed preferences and restores all categories explicitly', async ({ page }) => {
  const f = await setup(page); let m = await f.open();
  let dialog = await configure(page);
  await dialog.getByRole('checkbox', { name: 'Restaurantes sintéticos' }).check();
  await dialog.getByRole('button', { name: 'Guardar categorías frecuentes' }).click();
  m = await f.open(b);
  expect(await values(page)).toEqual(all);
  m = await f.open(a);
  expect(await values(page)).toEqual(['', 'synthetic-restaurants']);
  await m.select.selectOption('synthetic-restaurants');
  dialog = await configure(page);
  await dialog.getByRole('checkbox', { name: 'Alimentación sintética' }).check();
  await dialog.press('Escape');
  await expect(m.configure).toBeFocused();
  expect(await values(page)).toEqual(['', 'synthetic-restaurants']);
  // The historical transaction editor still lists all categories.
  await page.getByRole('row', { name: /Supermercado sintético/u }).getByRole('button', { name: 'Editar' }).click();
  const editor = page.getByRole('dialog', { name: 'Revisar cambios' });
  await expect(editor.getByLabel('Categoría').getByRole('option', { name: /Alimentación sintética/u })).toHaveCount(1);
  await expect(editor.getByLabel('Categoría').getByRole('option', { name: /Ingresos sintéticos/u })).toHaveCount(1);
  await editor.press('Escape');
  dialog = await configure(page);
  await dialog.getByRole('button', { name: 'Restablecer todas' }).click();
  await dialog.getByRole('button', { name: 'Guardar categorías frecuentes' }).click();
  expect(await values(page)).toEqual(all);
  await expect(m.select).toHaveValue('synthetic-restaurants');
  expect(f.writes).toEqual([]);
});

test('storage read and write failures keep all categories available and never claim saved', async ({ page }) => {
  await page.addInitScript(keyPrefix => {
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
    Storage.prototype.getItem = function(key) { if (key.startsWith(keyPrefix)) throw new Error('blocked'); return get.call(this, key); };
    Storage.prototype.setItem = function(key, value) { if (key.startsWith(keyPrefix)) throw new Error('blocked'); return set.call(this, key, value); };
  }, prefix);
  const f = await setup(page); const m = await f.open();
  expect(await values(page)).toEqual(all);
  await expect(m.form.getByText('No se pudo leer la preferencia. Se muestran todas las categorías.')).toBeVisible();
  const dialog = await configure(page);
  await dialog.getByRole('checkbox', { name: 'Restaurantes sintéticos' }).check();
  await dialog.getByRole('button', { name: 'Guardar categorías frecuentes' }).click();
  const error = 'No se pudo guardar la preferencia. Se muestran todas las categorías.';
  await expect(dialog.getByRole('alert')).toHaveText(error);
  await expect(dialog).toBeVisible();
  await dialog.press('Escape');
  await expect(dialog).not.toBeVisible();
  // Native Escape closes immediately, but the close event unmounts the dialog asynchronously.
  await expect(page.locator('dialog.manual-category-dialog')).toHaveCount(0);
  await expect(m.configure).toBeFocused();
  expect(await values(page)).toEqual(all);
  const status = m.form.getByRole('status').filter({ hasText: error });
  await expect(status).toHaveText(error);
  await expect(status).toBeVisible();
  await expect(m.form.getByText(error, { exact: true })).toHaveCount(1);
  expect(f.writes).toEqual([]);
});

test('removed favorite IDs never leave the manual selector empty', async ({ page }) => {
  await page.addInitScript(storageKey => localStorage.setItem(storageKey, JSON.stringify({
    version: 1, categoryIds: ['removed-category'],
  })), prefix + a);
  const f = await setup(page); const m = await f.open();
  expect(await values(page)).toEqual(all);
  await expect(m.form.getByRole('button', { name: /Mostrar todas las categorías/u })).toHaveCount(0);
  const dialog = await configure(page);
  await expect(dialog.getByText('Sin selección: se mostrarán todas.')).toBeVisible();
  expect(await dialog.getByRole('checkbox', { checked: true }).count()).toBe(0);
  await dialog.press('Escape');
  expect(f.writes).toEqual([]);
});
