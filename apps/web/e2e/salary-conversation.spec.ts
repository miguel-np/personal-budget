import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('prepares an optional salary conversation on the device and never sends it', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/planning');
  const panel = page.locator('#planning-salary-prep');
  await panel.getByText('Preparar una conversación salarial', { exact: true }).press('Enter');
  const prepare = panel.getByRole('button', { name: 'Preparar guion' });
  const fact = panel.getByLabel('Hecho que puedes explicar');
  const goal = panel.getByLabel('Qué quieres pedir');
  const requests: string[] = [];
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  page.on('request', entry => { if (/^https?:/u.test(entry.url())) requests.push(entry.url()); });
  const readStorage = () => page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
  const saved = await readStorage();
  await prepare.press('Enter');
  await expect(fact).toBeFocused();
  await expect(fact).toHaveAttribute('aria-invalid', 'true');
  await fact.fill('Coordiné la entrega de ejemplo');
  await prepare.press('Enter');
  await expect(goal).toBeFocused();
  await goal.fill('Revisar el horario y la remuneración de mi puesto');
  await panel.getByLabel('Alternativa que aceptarías (opcional)').fill('Una nueva revisión en tres meses');
  await prepare.press('Enter');
  const title = panel.getByRole('heading', { name: 'Guion para ensayar' });
  await expect(title).toBeFocused();
  const script = panel.getByRole('region', { name: 'Guion para ensayar' });
  await expect(script.getByText('No se han consultado. El guion no valida cifras de mercado.')).toBeVisible();
  await expect(script.locator('blockquote')).toContainText('Coordiné la entrega de ejemplo');
  await panel.getByLabel('Tipo de conversación').selectOption('offer');
  await expect(title).toHaveCount(0);
  await prepare.press('Enter');
  await expect(script.locator('blockquote')).toContainText('Gracias por la oferta');
  expect(downloads).toBe(0);
  const started = page.waitForEvent('download');
  const downloadButton = panel.getByRole('button', { name: 'Descargar guion (.txt)' });
  await downloadButton.press('Enter');
  const file = await started;
  expect(file.suggestedFilename()).toBe('guion-conversacion-salarial.txt');
  const text = await readFile(await file.path(), 'utf8');
  expect(text).toContain('Gracias por la oferta');
  expect(text).toContain('Referencias de mercado: no se han consultado.');
  expect(text).toContain('Coordiné la entrega de ejemplo');
  await expect(downloadButton).toBeFocused();

  expect(requests).toEqual([]);
  expect(await readStorage()).toBe(saved);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await page.reload();
  await panel.getByText('Preparar una conversación salarial', { exact: true }).press('Enter');
  await expect(fact).toHaveValue('');
  await expect(title).toHaveCount(0);
});
