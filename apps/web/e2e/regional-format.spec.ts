import { expect, test } from '@playwright/test';

const fixtureApi = 'http://127.0.0.1:3000';

test.beforeEach(async ({ request }) => { await request.post(fixtureApi + '/__test__/reset'); });

test('settings persist theme and regional formatting and reset only local preferences', async ({ page, request }) => {
  const summaryUrl = '/?startDate=2026-03-04&endDate=2026-03-24';
  const pageLanguage = page.locator('html');
  const currentIncome = page.locator('.summary-lead-flow div').filter({ hasText: 'Ingresos' });
  const periodDates = page.locator('.summary-lead-period > span').first();

  await page.goto(summaryUrl);
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
  await expect(pageLanguage).toHaveAttribute('lang', 'es');
  await expect(currentIncome).toContainText('4250,00');
  await expect(periodDates).toContainText('mar');
  await expect(periodDates).not.toHaveAttribute('lang', 'en-GB');

  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Centro de configuración' })).toBeVisible();
  await page.getByLabel('Tema').selectOption('light');
  await page.getByLabel('Formato de fechas e importes').selectOption('en-GB');
  await page.getByRole('button', { name: 'Guardar preferencias de interfaz' }).click();
  await expect(page.locator('.settings-center').getByRole('status')).toContainText('Preferencias de interfaz guardadas localmente');
  await expect.poll(async () => {
    const state = await (await request.get(fixtureApi + '/__test__/state')).json();
    return state.appPreferences;
  }).toEqual({ theme: 'light', locale: 'en-GB' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(pageLanguage).toHaveAttribute('lang', 'es');
  await expect(page.getByRole('heading', { name: 'Configuración', exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByLabel('Formato de fechas e importes')).toHaveValue('en-GB');
  await expect(pageLanguage).toHaveAttribute('lang', 'es');
  await page.goto(summaryUrl);
  await expect(currentIncome).toContainText('€4,250.00');
  await expect(periodDates).toContainText('Mar');
  await expect(periodDates).toHaveAttribute('lang', 'en-GB');
  await expect(pageLanguage).toHaveAttribute('lang', 'es');
  await page.goto('/assistant');
  await page.getByLabel('Mes a comparar').fill('2026-03');
  await page.getByText('Ir a una tarea o consulta', { exact: true }).press('Enter');
  await page.getByRole('link', { name: 'Revisar el mes', exact: true }).click();
  const reviewTask = page.getByRole('region', { name: 'Revisar el mes' });
  await expect(reviewTask.locator('[lang="en-GB"]')).toHaveText('March 2026');
  await expect(pageLanguage).toHaveAttribute('lang', 'es');
  await page.goto('/settings');

  const resetPreferencesButton = page.getByRole('button', { name: 'Restablecer preferencias locales' });
  await resetPreferencesButton.click();
  const resetPreferencesDialog = page.getByRole('alertdialog', { name: '¿Restablecer las preferencias?' });
  await expect(resetPreferencesDialog.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(resetPreferencesDialog).toHaveCount(0);
  await expect(resetPreferencesButton).toBeFocused();

  await resetPreferencesButton.click();
  await page.getByRole('alertdialog', { name: '¿Restablecer las preferencias?' }).getByRole('button', { name: 'Restablecer preferencias' }).click();
  await expect(page.locator('.settings-center').getByRole('status').filter({ hasText: 'Preferencias locales restablecidas' })).toBeVisible();
  await expect.poll(async () => {
    const state = await (await request.get(fixtureApi + '/__test__/state')).json();
    return state.appPreferences;
  }).toEqual({ theme: 'system', locale: 'es-ES' });
  const finalState = await (await request.get(fixtureApi + '/__test__/state')).json();
  expect(finalState.currencyPreferences.displayCurrency).toBe('EUR');
  expect(finalState.accountScope).toEqual({ mode: 'all', accountIds: [] });
  await expect(pageLanguage).toHaveAttribute('lang', 'es');
  await expect(page.getByLabel('Formato de fechas e importes')).toHaveValue('es-ES');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Bienvenido a Personal Budget' })).toBeVisible();
  await expect(pageLanguage).toHaveAttribute('lang', 'es');
});
