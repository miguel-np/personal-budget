import { expect, test } from '@playwright/test';

test.use({ timezoneId: 'UTC' });
const fixture = 'http://127.0.0.1:3000';
test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

test('a late editor focus request never overrides a newer commitment action', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const writes: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.route(/\/api\/v1\/planning\?month=/u, async route => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.commitments = [{
      id: 'editorial-insurance', title: 'Seguro del hogar', amountMinor: 36_000, date: '2099-12-01',
      direction: 'expense', frequency: 'yearly', notes: 'Anotado', status: 'active', currency: 'EUR',
      scopeMatches: true, currencyMatches: true,
    }];
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/goals');
  const insurance = page.locator('.commitment-card')
    .filter({ has: page.getByRole('heading', { name: 'Seguro del hogar', exact: true }) }).getByRole('button', { name: 'Editar', exact: true });
  const field = page.getByRole('textbox', { name: 'Concepto', exact: true });
  const endEdit = page.getByRole('button', { name: 'Cancelar edición', exact: true });
  await insurance.press('Enter');
  await expect(field).toBeFocused();
  await field.fill('Seguro revisado sin guardar');

  // Reopen the current draft and move focus in the same rendering turn.
  // The pending editor-focus callback must not reclaim it.
  const focusMoved = await insurance.evaluate(button => {
    (button as HTMLButtonElement).focus();
    (button as HTMLButtonElement).click();
    const edit = Array.from(document.querySelectorAll('button')).find(candidate => candidate.textContent?.trim() === 'Cancelar edición');
    edit?.focus();
    return document.activeElement === edit;
  });
  expect(focusMoved).toBe(true);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(endEdit).toBeFocused({ timeout: 500 });
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('alertdialog', { name: '¿Descartar los cambios del compromiso?' });
  await expect(dialog.getByRole('button', { name: 'Cancelar', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(endEdit).toBeFocused();
  await expect(field).toHaveValue('Seguro revisado sin guardar');
  expect(writes).toEqual([]);
});
