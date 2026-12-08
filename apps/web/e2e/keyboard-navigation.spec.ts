import { expect, test } from '@playwright/test';

test('skip navigation, route focus and horizontal navigation stay keyboard accessible', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 812 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();

  const skipLink = page.getByRole('link', { name: 'Saltar al contenido principal' });
  await page.keyboard.press('Tab');
  await expect(skipLink).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();

  await page.getByRole('navigation', { name: 'Secciones de la aplicación' })
    .getByRole('link', { name: 'Movimientos', exact: true }).click();
  await expect(page).toHaveURL('/movements');
  await expect(page.getByRole('heading', { name: 'Movimientos', level: 1 })).toBeFocused();

  await page.goto('/settings');
  const navigation = page.getByRole('navigation', { name: 'Secciones de la aplicación' });
  const activeLink = navigation.locator('[aria-current="page"]');
  const position = await activeLink.evaluate((link) => {
    const nav = link.closest('.nav-list');
    if (!nav) throw new Error('Navigation container is missing');
    const navRect = nav.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    return { navLeft: navRect.left, navRight: navRect.right, linkLeft: linkRect.left, linkRight: linkRect.right };
  });
  expect(position.linkLeft).toBeGreaterThanOrEqual(position.navLeft - 1);
  expect(position.linkRight).toBeLessThanOrEqual(position.navRight + 1);
});
