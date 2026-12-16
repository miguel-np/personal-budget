import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => { await request.post('http://127.0.0.1:3000/__test__/reset'); });

test('downloads only an explicitly completed local validation plan', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/planning');
  const simulator = page.locator('#planning-extra-income');
  const simSummary = simulator.getByText('Simular ingresos extra', { exact: true });
  await simSummary.press('Enter');
  await simulator.getByLabel('Nombre de la idea (opcional)').fill('Idea separada del simulador');
  await simSummary.press('Enter');
  const panel = page.locator('#planning-income-validation');
  await panel.getByText('Validar una idea en 30 días', { exact: true }).press('Enter');
  const idea = panel.getByLabel('Idea que quieres validar');
  const budget = panel.getByLabel('Gasto máximo (€)');
  const button = panel.getByRole('button', { name: 'Descargar plan (.txt)' });
  const requests: string[] = [];
  let downloads = 0;
  const localState = () => page.evaluate(() => JSON.stringify([location.href, Object.entries(localStorage), Object.entries(sessionStorage)]));
  const baseline = await localState();
  page.on('request', (request) => { if (/^https?:/u.test(request.url())) requests.push(request.url()); });
  page.on('download', () => { downloads += 1; });

  await button.press('Enter');
  await expect(idea).toBeFocused();
  await expect(idea).toHaveAttribute('aria-invalid', 'true');
  await idea.fill('Clases de encuadernación');
  await budget.fill('-5');
  await panel.getByLabel('Qué harás en 30 días').fill('Pedir opinión\nHacer una sesión de prueba');
  await panel.getByLabel('Qué señal de demanda observarás').fill('Reservas confirmadas');
  await panel.getByLabel('Cuándo seguirás o descartarás la idea').fill('Seguir solo si hay tres reservas');
  await button.press('Enter');
  await expect(budget).toBeFocused();
  await expect(budget).toHaveAccessibleDescription(/siete cifras enteras/u);
  expect(downloads).toBe(0);
  await budget.fill('0');
  await expect(budget).not.toHaveAttribute('aria-invalid', 'true');

  for (const theme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  const download = page.waitForEvent('download');
  await button.press('Enter');
  const file = await download;
  expect(file.suggestedFilename()).toBe('plan-validacion-30-dias.txt');
  const contents = await readFile(await file.path(), 'utf8');
  expect(contents).not.toContain('Idea separada del simulador');
  expect(contents).toMatch(
    /^Plan de 30 días[^]*Clases de encuadernación[^]*Gasto máximo \(€\)\n0,00\s*€[^]*Pedir opinión\nHacer una sesión de prueba[^]*Reservas confirmadas[^]*Seguir solo si hay tres reservas/u,
  );
  expect(downloads).toBe(1);
  expect(await localState()).toBe(baseline);
  expect(requests).toEqual([]);

  await page.reload();
  await panel.getByText('Validar una idea en 30 días', { exact: true }).press('Enter');
  await expect(idea).toHaveValue('');
  await expect(budget).toHaveValue('');
});
