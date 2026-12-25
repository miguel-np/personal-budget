import { expect, test } from '@playwright/test';

for (const [width, colorScheme, forcedColors] of [[320, 'dark', 'none'], [768, 'light', 'none'], [1280, 'dark', 'none'], [768, 'dark', 'active'], [1280, 'light', 'active']] as const) {
  test(`${width}px ${colorScheme} ${forcedColors}: review period stays readable`, async ({ request, page }) => {
    await request.post('http://127.0.0.1:3000/__test__/reset');
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: 'reduce' });
    await page.goto('/review');
    const period = page.getByLabel('Periodo de revisión');
    const date = page.getByLabel('Fecha de referencia de la revisión');
    await expect(period).toBeVisible();
    const selected = ['Mensual', 'Semanal'];
    const periodHelp = [/mes natural/i, /semana de lunes a domingo/i];
    for (const [index, value] of ['monthly', 'weekly'].entries()) {
      await period.selectOption(value);
      await expect(period).toHaveValue(value);
      const metrics = await period.evaluate((el: HTMLSelectElement) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const label = el.selectedOptions[0].textContent ?? '';
        const available = rect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth) - 20;
        return { label, width: rect.width, height: rect.height, text: ctx.measureText(label).width, available };
      });
      expect.soft(metrics.label).toBe(selected[index]);
      await expect.soft(period).toHaveAccessibleDescription(periodHelp[index], { timeout: 500 });
      await expect.soft(period).toHaveAccessibleDescription(/No programa revisiones automáticas/, { timeout: 500 });
      expect.soft(metrics.text).toBeLessThanOrEqual(metrics.available);
      const dateBox = (await date.boundingBox())!;
      if (width >= 768) expect.soft(metrics.height).toBeLessThanOrEqual(dateBox.height + 1);
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('a month link explains the selected period without generating a review', async ({ request, page }) => {
  await request.post('http://127.0.0.1:3000/__test__/reset');
  const writes: string[] = [];
  page.on('request', entry => {
    if (new URL(entry.url()).pathname.startsWith('/api/v1/') && entry.method() !== 'GET') writes.push(entry.method());
  });
  await page.goto('/review?month=2026-11');
  const period = page.getByLabel('Periodo de revisión');
  await expect(period).toHaveValue('monthly');
  await expect(period).toHaveAccessibleDescription(/mes natural.*mes elegido/i);
  await period.selectOption('weekly');
  await expect(period).toHaveAccessibleDescription(/semana de lunes a domingo/i);
  await expect(period).not.toHaveAccessibleDescription(/mes elegido/i);
  expect(writes).toEqual([]);
});
