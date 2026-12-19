import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const unknownText = 'Importe no disponible: divisa de origen desconocida';
const base = { source: 'recurring_candidate', date: '2026-04-06', direction: 'expense', frequency: 'monthly', status: 'candidate' };
const items = [
  { ...base, id: 'candidate:unknown', title: 'Patrón sin divisa', currency: null, amountMinor: 1200 },
  { ...base, id: 'candidate:eur', title: 'Patrón en euros', currency: 'EUR', amountMinor: 2400 },
];

test('unknown recurrence still appears without false GBP amounts in Resumen and both agenda views', async ({ page, request }) => {
  await request.post(fixture + '/__test__/reset');
  await page.clock.setFixedTime(new Date('2026-04-04T12:00:00.000Z'));
  await page.setViewportSize({ width: 320, height: 640 });
  const writes: string[] = [];
  page.on('request', (entry) => {
    if (new URL(entry.url()).pathname.startsWith('/api/') && entry.method() !== 'GET') writes.push(entry.method());
  });
  await page.route(/\/api\/v1\/planning(?:\?[^#]*)?$/, async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    const month = new URL(route.request().url()).searchParams.get('month') ?? '2026-04';
    return route.fulfill({ response, json: { data: {
      ...payload.data, month, asOfDate: '2026-04-04', currency: 'GBP', calendarItems: month === '2026-04' ? items : [],
    } } });
  });
  await page.goto('/');
  const summary = page.getByRole('article', { name: 'Próximos cargos e ingresos' });
  const unknown = summary.getByRole('listitem').filter({ hasText: 'Patrón sin divisa' });
  await expect(unknown).toContainText(unknownText);
  await expect(unknown).not.toContainText(/12,00|GBP|£/);
  await expect(summary.getByRole('listitem').filter({ hasText: 'Patrón en euros' })).toContainText(/24,00\s*€/u);

  await page.goto('/goals');
  const agenda = page.getByRole('region', { name: 'Compromisos y próximos movimientos' });
  const unknownAgenda = agenda.locator('.agenda-item').filter({ hasText: 'Patrón sin divisa' });
  const knownAgenda = agenda.locator('.agenda-item').filter({ hasText: 'Patrón en euros' });
  await expect(unknownAgenda).toContainText(unknownText);
  await expect(unknownAgenda).not.toContainText(/12,00|GBP|£/);
  await expect(knownAgenda).toContainText(/24,00\s*€/u);
  await agenda.getByRole('button', { name: 'Calendario mensual' }).press('Enter');
  const calendar = agenda.getByRole('region', { name: /^Calendario de/ });
  await expect(calendar).toContainText('Patrón sin divisa');
  await expect(unknownAgenda).toContainText(unknownText);
  await expect(knownAgenda).toContainText(/24,00\s*€/u);
  expect(writes).toEqual([]);
});
