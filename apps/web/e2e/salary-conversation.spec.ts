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
  await panel.evaluate((element) => {
    element.addEventListener('focusin', (event) => {
      const field = event.target;
      if (!(field instanceof HTMLTextAreaElement)) return;
      const description = field.getAttribute('aria-describedby');
      field.dataset.focusDescription = description ? document.getElementById(description)?.textContent?.trim() ?? '' : '';
    });
  });
  await prepare.press('Enter');
  await expect(fact).toBeFocused();
  await expect(fact).toHaveAttribute('data-focus-description', 'Añade un hecho concreto, como un logro o una responsabilidad.');
  await expect(fact).toHaveAttribute('aria-invalid', 'true');
  await fact.fill('Coordiné la entrega de ejemplo');
  await prepare.press('Enter');
  await expect(goal).toBeFocused();
  await expect(goal).toHaveAttribute('data-focus-description', 'Escribe qué quieres pedir.');
  await goal.fill('Revisar el horario y la remuneración de mi puesto');
  const alternative = panel.getByLabel('Alternativa que quieres proponer (opcional)');
  await expect(alternative).toHaveAccessibleDescription('Se incluye en el guion y en la descarga. No escribas aquí tu mínimo privado.');
  await alternative.fill('Una nueva revisión en tres meses');
  await prepare.press('Enter');
  const title = panel.getByRole('heading', { name: 'Guion para ensayar' });
  await expect(title).toBeFocused();
  const script = panel.getByRole('region', { name: 'Guion para ensayar' });
  await expect(script.getByText('No se han consultado. El guion no valida cifras de mercado.')).toBeVisible();
  await expect(script.locator('blockquote')).toContainText('Coordiné la entrega de ejemplo');
  await expect(script.locator('blockquote')).toContainText('Una nueva revisión en tres meses');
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
  expect(text).toContain('Una nueva revisión en tres meses');
  await expect(downloadButton).toBeFocused();
  await alternative.fill('');
  await expect(title).toHaveCount(0);
  await prepare.press('Enter');
  await expect(script.locator('blockquote')).not.toContainText('me gustaría valorar esta alternativa');
  const [withoutAlternative] = await Promise.all([page.waitForEvent('download'), downloadButton.press('Enter')]);
  const optionalText = await readFile(await withoutAlternative.path(), 'utf8');
  expect(optionalText).not.toContain('me gustaría valorar esta alternativa');
  expect(optionalText).not.toContain('Una nueva revisión en tres meses');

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

test('the planning jump opens and focuses the guide without resetting its draft', async ({ page, context, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/planning');
  const panel = page.locator('#planning-salary-prep');
  const summary = panel.locator('summary');
  const jump = page.getByRole('link', { name: 'Conversación salarial', exact: true });
  const fact = panel.getByLabel('Hecho que puedes explicar');
  await expect(panel).not.toHaveAttribute('open', '');

  const [newTab] = await Promise.all([
    context.waitForEvent('page'), jump.click({ modifiers: ['ControlOrMeta'] }),
  ]);
  await expect(newTab).toHaveURL(/\/planning#planning-salary-prep$/u);
  await expect(newTab.locator('#planning-salary-prep summary')).toBeFocused();
  await expect(page).toHaveURL(/\/planning$/u);
  await expect(panel).not.toHaveAttribute('open', '');
  await newTab.close();

  const requests: string[] = [];
  page.on('request', entry => { if (/^https?:/u.test(entry.url())) requests.push(entry.url()); });
  await jump.press('Enter');
  await expect(page).toHaveURL(/\/planning#planning-salary-prep$/u);
  await expect(summary).toBeFocused();
  await expect(summary).toBeInViewport();
  await expect(fact).toHaveValue('');
  await fact.fill('Coordiné una entrega sintética');
  await summary.press('Enter');
  await expect(panel).not.toHaveAttribute('open', '');
  await jump.press('Enter');
  await expect(summary).toBeFocused();
  await expect(fact).toHaveValue('Coordiné una entrega sintética');
  await expect(panel.getByRole('heading', { name: 'Guion para ensayar' })).toHaveCount(0);

  await summary.press('Enter');
  await page.getByRole('link', { name: 'Sugerencias', exact: true }).press('Enter');
  await expect(page).toHaveURL(/\/planning#planning-suggestions$/u);
  await expect(summary).not.toBeFocused();
  await expect(panel).not.toHaveAttribute('open', '');
  expect(requests).toEqual([]);
});

test('the income task opens the salary guide without generating or saving anything', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const actions: string[] = [];
  page.on('request', entry => {
    const url = new URL(entry.url());
    if (/^https?:/u.test(url.protocol) && (url.hostname !== '127.0.0.1' ||
        (url.pathname.startsWith('/api/v1/') && entry.method() !== 'GET'))) actions.push(url.pathname);
  });
  await page.goto('/assistant');
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
  await page.getByText('Planificar mi dinero', { exact: true }).press('Enter');
  await page.getByRole('link', { name: 'Explorar ingresos extra', exact: true }).press('Enter');
  const task = page.getByRole('region', { name: 'Explorar ingresos extra' });
  const link = task.getByRole('link', { name: 'preparar una conversación salarial', exact: true });
  await expect(task.getByRole('link', { name: 'Abrir simulador de ingresos' })).toBeVisible();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await link.press('Enter');
  await expect(page).toHaveURL(/\/planning#planning-salary-prep$/u);
  const panel = page.locator('#planning-salary-prep');
  await expect(panel.locator('summary')).toBeFocused();
  await expect(panel.locator('summary')).toBeInViewport();
  await expect(panel.getByLabel('Hecho que puedes explicar')).toHaveValue('');
  await expect(panel.getByRole('heading', { name: 'Guion para ensayar' })).toHaveCount(0);
  await expect(page.locator('#planning-extra-income')).not.toHaveAttribute('open', '');
  expect(actions).toEqual([]);
});

test('keeps private salary notes and amounts out of downloads and clears them on close', async ({ page, request }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/planning');
  const panel = page.locator('#planning-salary-prep');
  await panel.getByText('Preparar una conversación salarial', { exact: true }).click();
  const traffic: string[] = [];
  page.on('request', entry => { if (/^https?:/u.test(entry.url())) traffic.push(entry.url()); });
  const open = panel.getByRole('button', { name: 'Comparar salarios en privado' });
  await open.click();
  await panel.getByLabel('Sector (opcional)').fill('Marcador sintético privado');
  const current = panel.getByLabel('Sueldo actual en euros brutos');
  await current.pressSequentially('1000000,001');
  await expect(current).toHaveValue('1000000,001');
  await expect(current).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByText(/Diferencia anual/)).toHaveCount(0);
  await current.fill('2100,01');
  await panel.getByLabel('Periodicidad · Sueldo actual').selectOption('14');
  const offer = panel.getByLabel('Oferta o importe que quieres pedir en euros brutos');
  await offer.fill('2450,01');
  await panel.getByLabel('Periodicidad · Oferta').selectOption('12');
  await panel.getByRole('checkbox', { name: /misma jornada/ }).check();
  await expect(panel.getByText(/Diferencia anual · -0,02/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await panel.getByLabel('Hecho que puedes explicar').fill('Logro sintético');
  await panel.getByLabel('Qué quieres pedir').fill('Revisión de funciones');
  await panel.getByRole('button', { name: 'Preparar guion' }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: /Descargar guion/ }).click()]);
  expect(await readFile(await file.path(), 'utf8')).not.toMatch(/Marcador|2100|2450|29[.\s]?400|0,02/u);
  await offer.fill('2500');
  await expect(panel.getByText(/Diferencia anual/)).toHaveCount(0);
  await panel.getByRole('button', { name: /Borrar y cerrar/ }).click();
  await open.click();
  await expect(current).toHaveValue('');
  await expect(panel.getByLabel('Sector (opcional)')).toHaveValue('');
  expect(traffic).toEqual([]);
});
