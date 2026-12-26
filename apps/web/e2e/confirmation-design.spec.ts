import { expect, test, type Locator } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

async function inspectDialog(dialog: Locator, tone: 'default' | 'danger', width: number) {
  const visual = await dialog.evaluate((element, requestedTone) => {
    const style = getComputedStyle(element);
    const buttons = [...element.querySelectorAll('button')];
    const title = element.querySelector('h2')!;
    const description = element.querySelector('p')!;
    function token(name: string) {
      const probe = document.createElement('span');
      probe.style.color = style.getPropertyValue(name).trim();
      element.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }
    function lum(color: string) {
      const channels = color.match(/\d+(?:\.\d+)?/gu)!.slice(0, 3).map(Number);
      return channels.map(value => {
        const channel = value / 255;
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
      }).reduce((total, value, index) => total + value * [.2126, .7152, .0722][index]!, 0);
    }
    function ratio(foreground: string, background: string) {
      const a = lum(foreground), b = lum(background);
      return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    }
    const bounds = element.getBoundingClientRect();
    const [cancel, confirm] = buttons.map(button => {
      const css = getComputedStyle(button);
      const box = button.getBoundingClientRect();
      return {
        fill: css.backgroundColor, ink: css.color, contrast: ratio(css.color, css.backgroundColor),
        width: box.width, height: box.height,
        focusContrast: ratio(css.outlineColor, style.backgroundColor),
        focusWidth: parseFloat(css.outlineWidth), focusStyle: css.outlineStyle,
      };
    });
    const requested = requestedTone === 'danger';
    return {
      width: bounds.width, left: bounds.left, right: bounds.right,
      surface: style.backgroundColor, expectedSurface: token('--control-panel'),
      titleContrast: ratio(getComputedStyle(title).color, style.backgroundColor),
      copyContrast: ratio(getComputedStyle(description).color, style.backgroundColor),
      cancel: cancel!, confirm: confirm!,
      cancelExpected: token('--control-surface'),
      expectedFill: token(requested ? '--feedback-error-surface' : '--action-fill'),
      expectedInk: token(requested ? '--negative' : '--action-text'),
      motion: style.animationName,
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
      documentWidth: document.documentElement.scrollWidth,
    };
  }, tone);
  expect.soft(visual.titleContrast).toBeGreaterThanOrEqual(4.5);
  expect.soft(visual.copyContrast).toBeGreaterThanOrEqual(4.5);
  expect.soft(visual.cancel.contrast).toBeGreaterThanOrEqual(4.5);
  expect.soft(visual.confirm.contrast).toBeGreaterThanOrEqual(4.5);
  expect.soft(visual.surface).toBe(visual.expectedSurface);
  expect.soft(visual.cancel.fill).toBe(visual.cancelExpected);
  expect.soft(visual.confirm.fill).toBe(visual.expectedFill);
  expect.soft(visual.confirm.ink).toBe(visual.expectedInk);
  expect.soft(visual.cancel.fill).not.toBe(visual.confirm.fill);
  expect.soft(visual.cancel.focusContrast).toBeGreaterThanOrEqual(3);
  expect.soft(visual.cancel.focusStyle).toBe('solid');
  expect.soft(visual.cancel.focusWidth).toBeGreaterThanOrEqual(2);
  for (const control of [visual.cancel, visual.confirm]) {
    expect.soft(control.width).toBeGreaterThanOrEqual(44);
    expect.soft(control.height).toBeGreaterThanOrEqual(44);
  }
  expect.soft(visual.left).toBeGreaterThanOrEqual(0);
  expect.soft(visual.right).toBeLessThanOrEqual(width + 1);
  expect.soft(visual.documentWidth).toBeLessThanOrEqual(width + 1);
  expect.soft(visual.reduced).toBe(true);
  expect.soft(visual.motion).toBe('none');
}

for (const width of [320, 768, 1280]) {
  for (const theme of ['light', 'dark'] as const) {
    test('confirmation actions stay distinct, readable and keyboard safe at ' + width + ' ' + theme, async ({ page, request }) => {
      const reset = await request.post(fixture + '/__test__/reset');
      expect(reset.ok()).toBe(true);
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      const writes: string[] = [];
      await page.route('**/api/**', route => {
        if (route.request().method() === 'GET') return route.fallback();
        writes.push(route.request().method() + ' ' + new URL(route.request().url()).pathname);
        return route.abort();
      });
      await page.goto('/settings');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const resetButton = page.getByRole('button', { name: 'Restablecer preferencias locales', exact: true });
      await resetButton.press('Enter');
      const normal = page.getByRole('alertdialog', { name: '¿Restablecer las preferencias?' });
      const cancel = normal.getByRole('button', { name: 'Cancelar', exact: true });
      await expect(cancel).toBeFocused();
      await inspectDialog(normal, 'default', width);
      await page.keyboard.press('Tab');
      await expect(normal.getByRole('button', { name: 'Restablecer preferencias', exact: true })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(cancel).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(normal).toHaveCount(0);
      await expect(resetButton).toBeFocused();

      await page.goto('/goals');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.getByText('Datos locales, ámbito y copias de seguridad', { exact: true }).press('Enter');
      const deleteButton = page.getByRole('button', { name: 'Borrar planificación local', exact: true });
      await deleteButton.press('Enter');
      const danger = page.getByRole('alertdialog', { name: '¿Eliminar toda la planificación local?' });
      const dangerCancel = danger.getByRole('button', { name: 'Cancelar', exact: true });
      await expect(dangerCancel).toBeFocused();
      await inspectDialog(danger, 'danger', width);
      await page.keyboard.press('Shift+Tab');
      await expect(danger.getByRole('button', { name: 'Eliminar todo', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(danger).toHaveCount(0);
      await expect(deleteButton).toBeFocused();
      expect(writes).toEqual([]);
    });
  }
}
