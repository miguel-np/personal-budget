import { expect, test, type Locator } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

async function pressAndReadAtKeyup(region: Locator, key: string): Promise<number> {
  await region.evaluate(element => {
    element.addEventListener('keyup', () => {
      element.setAttribute('data-test-keyup-scroll', String(element.scrollLeft));
    }, { once: true });
  });
  await region.press(key);
  return Number(await region.getAttribute('data-test-keyup-scroll'));
}

for (const width of [320, 768]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`monthly trend arrow scrolling completes before releasing the key at ${width}px ${theme}`, async ({ page, request }) => {
      const reset = await request.post(fixture + '/__test__/reset');
      expect(reset.ok()).toBe(true);
      await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const region = page.locator('.monthly-trend-panel').getByRole('region', { name: /Tabla de tendencia mensual/ });
      await expect(region.getByRole('table')).toBeVisible();
      const maximum = await region.evaluate(element => {
        element.scrollLeft = 0;
        return element.scrollWidth - element.clientWidth;
      });
      expect(maximum).toBeGreaterThan(0);
      await region.focus();
      expect(await pressAndReadAtKeyup(region, 'ArrowRight')).toBeGreaterThan(0);
      expect(await pressAndReadAtKeyup(region, 'ArrowLeft')).toBe(0);
      expect(await pressAndReadAtKeyup(region, 'ArrowLeft')).toBe(0);
      await expect(region).toBeFocused();
      await region.evaluate(element => { element.scrollLeft = element.scrollWidth; });
      expect(await pressAndReadAtKeyup(region, 'ArrowRight')).toBe(maximum);
      expect(await pressAndReadAtKeyup(region, 'ArrowLeft')).toBeLessThan(maximum);
      // The region owns only plain horizontal arrows; it does not consume other key events.
      const nativeKeys = await region.evaluate(element => [
        { key: 'ArrowDown' }, { key: 'ArrowRight', shiftKey: true }, { key: 'ArrowLeft', ctrlKey: true },
        { key: 'ArrowRight', metaKey: true }, { key: 'ArrowLeft', altKey: true },
      ].map(init => element.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }))));
      expect(nativeKeys).toEqual([true, true, true, true, true]);
      const trigger = region.getByRole('button', { name: /Ver importes de/ }).first();
      await region.press('Tab');
      await expect(trigger).toBeFocused();
      const descendantArrow = await trigger.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowRight', bubbles: true, cancelable: true,
      })));
      expect(descendantArrow).toBe(true);
      await expect.poll(() => trigger.evaluate(element => {
        const button = element.getBoundingClientRect();
        const month = element.closest('tr')!.firstElementChild!.getBoundingClientRect();
        const wrapper = element.closest('.trend-table-wrap')!.getBoundingClientRect();
        return Math.max(month.right - button.left, button.right - wrapper.right);
      })).toBeLessThanOrEqual(1);
    });
  }
}
