import { expect, test, type Locator } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

async function expectTextContrast(text: Locator, minimumSize = 12) {
  await expect(text).toBeVisible();
  const metrics = await text.evaluate((element) => {
    const channels = (color: string) => color.match(/[\d.]+/gu)?.map(Number) ?? [];
    const blend = (front: number[], back: number[]) =>
      back.map((channel, index) => (front[index] ?? 0) * (front[3] ?? 1) + channel * (1 - (front[3] ?? 1)));
    const luminance = (rgb: number[]) => [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
      const component = (rgb[index] ?? 0) / 255;
      return sum + weight * (component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4);
    }, 0);
    const layers: number[][] = [];
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      layers.unshift(channels(getComputedStyle(ancestor).backgroundColor));
    }
    const style = getComputedStyle(element);
    const background = layers.reduce((surface, layer) => blend(layer, surface), [255, 255, 255]);
    const foreground = blend(channels(style.color), background);
    const a = luminance(background);
    const b = luminance(foreground);
    return { ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), size: Number.parseFloat(style.fontSize) };
  });
  const label = (await text.textContent())?.trim();
  expect(metrics.ratio, label).toBeGreaterThanOrEqual(4.5);
  expect(metrics.size, label).toBeGreaterThanOrEqual(minimumSize);
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`financial detail text remains readable in ${theme} at ${width}px`, async ({ page, request }) => {
      await request.post(fixture + '/__test__/reset');
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });

      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expectTextContrast(page.locator('.category-bar-label span').first());
      await expectTextContrast(page.locator('.category-bar-label strong').first());
      const coverage = page.locator('.detail-line').filter({ hasText: 'Movimientos consolidados' });
      await expectTextContrast(coverage.locator('span'));
      await expectTextContrast(coverage.locator('strong'));
      await expectTextContrast(page.getByText('Ingreso mensual estimado', { exact: true }));

      await page.goto('/setup');
      await page.getByRole('button', { name: 'Personalizar análisis' }).click();
      const scope = page.getByRole('radiogroup', { name: 'Ámbito global de cuentas' });
      await expectTextContrast(scope.locator('label').filter({ hasText: 'Todas las cuentas abiertas' }));
      await expectTextContrast(scope.locator('label').filter({ hasText: 'Seleccionar cuentas' }));

      await page.goto('/movements');
      await expectTextContrast(page.locator('.transaction-note').filter({ hasText: 'Transferencia sintética' }).first());
      await page.getByRole('button', { name: 'Importar un extracto' }).press('Enter');
      await page.getByLabel('Archivo CSV, OFX o QFX compatible').setInputFiles({
        name: 'contraste.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('date;description;amount\n2026-12-01;Compra de prueba;-12.50\n'),
      });
      await expectTextContrast(page.locator('.file-caption strong'));
      await expectTextContrast(page.locator('.csv-sample-row span').filter({ hasText: '-12.50' }));
    });
  }
}

test('the contrast check rejects unreadable text nested in a readable card', async ({ page }) => {
  await page.setContent(
    '<div id="card" style="color:#172e35;background:#fff;font-size:16px">' +
    'Saldo ficticio <span style="color:#bbb">Nota de cobertura</span></div>',
  );
  const card = page.locator('#card');
  const note = card.getByText('Nota de cobertura', { exact: true });
  await expect(card).toBeVisible();
  await expect(note).toBeVisible();
  await expectTextContrast(card);
  await expect(expectTextContrast(note)).rejects.toThrow(/4\.5/);
});
