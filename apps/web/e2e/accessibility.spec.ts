import { expect, test } from '@playwright/test';

const sections = [
  { route: '/', heading: 'Resumen financiero' },
  { route: '/movements', heading: 'Movimientos' },
  { route: '/accounts', heading: 'Cuentas' },
  { route: '/patrimony', heading: 'Patrimonio y documentos' },
  { route: '/reports', heading: 'Informes' },
  { route: '/budgets', heading: 'Presupuestos' },
  { route: '/planning', heading: 'Planificación' },
  { route: '/intelligence', heading: 'Inteligencia financiera' },
  { route: '/review', heading: 'Revisión financiera' },
  { route: '/goals', heading: 'Objetivos' },
  { route: '/assistant', heading: 'Asistente' },
  { route: '/settings', heading: 'Configuración' },
] as const;

test('critical application sections retain basic accessible semantics', async ({ page }) => {
  for (const section of sections) {
    await page.goto(section.route);
    await expect(page.getByRole('heading', { name: section.heading, level: 1 })).toBeVisible();
    const audit = await page.evaluate(() => {
      const visible = (element: Element): boolean => {
        const style = getComputedStyle(element);
        return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
      };
      const textOf = (element: Element | null): string => element?.textContent?.trim() ?? '';
      const controls = Array.from(document.querySelectorAll(
        'button, [role="button"], a[href], [role="link"], input:not([type="hidden"]), select, textarea',
      )).filter(visible);
      const unnamed = controls.filter((element) => {
        if (element.getAttribute('aria-hidden') === 'true') return false;
        const labelledBy = element.getAttribute('aria-labelledby')?.split(/\\s+/u)
          .map((id) => textOf(document.getElementById(id))).join(' ').trim();
        const nativeLabels = 'labels' in element
          ? Array.from((element as HTMLInputElement).labels ?? []).map(textOf).join(' ').trim()
          : '';
        const accessibleName = element.getAttribute('aria-label')?.trim()
          || labelledBy || nativeLabels || textOf(element) || element.getAttribute('title')?.trim() || '';
        return accessibleName.length === 0;
      }).map((element) => element.tagName.toLowerCase() + (element.getAttribute('type') ? '[type=' + element.getAttribute('type') + ']' : ''));
      const imagesWithoutAlt = Array.from(document.querySelectorAll('img:not([alt])'))
        .filter(visible).map((element) => element.getAttribute('src') ?? '(unknown source)');
      return {
        language: document.documentElement.getAttribute('lang')?.trim() ?? '',
        mainLandmarks: document.querySelectorAll('main, [role="main"]').length,
        unnamed,
        imagesWithoutAlt,
      };
    });
    expect(audit.language, section.route + ' must declare the document language').not.toBe('');
    expect(audit.mainLandmarks, section.route + ' must expose one main landmark').toBe(1);
    expect(audit.unnamed, section.route + ' has unnamed interactive controls').toEqual([]);
    expect(audit.imagesWithoutAlt, section.route + ' has images without alt text').toEqual([]);
  }
});

test('keyboard users can reach a visible control with a visible focus indicator', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
  await page.keyboard.press('Tab');
  const focused = page.locator(':focus');
  await expect(focused).toBeVisible();
  const outlineWidth = await focused.evaluate((element) => getComputedStyle(element).outlineWidth);
  const outlineStyle = await focused.evaluate((element) => getComputedStyle(element).outlineStyle);
  expect(parseFloat(outlineWidth), 'focused control must have a visible outline').toBeGreaterThan(0);
  expect(outlineStyle).not.toBe('none');
});

test('keyboard traversal never traps focus or hides it at the 400% zoom equivalent', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 320, height: 256 });
  for (const section of sections) {
    await page.goto(section.route);
    await expect(page.getByRole('heading', { name: section.heading, level: 1 })).toBeVisible();
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate((selected) => { document.documentElement.dataset.theme = selected; }, theme);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const seen = new Set<string>();
      const hidden: string[] = [];
      let escaped = false;
      for (let step = 0; step < 150; step += 1) {
        await page.keyboard.press('Tab');
        await page.evaluate(async () => {
          // Loading indicators can animate indefinitely and do not determine focus visibility.
          const transitions = document.getAnimations().filter(
            (animation) => animation.effect?.getComputedTiming().endTime !== Infinity,
          );
          // Wait for observed completion, not a finished promise that can outlive a CSS transition.
          while (transitions.some((animation) => animation.playState === 'running')) {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          }
        });
        const state = await page.evaluate(() => {
          const element = document.activeElement as HTMLElement | null;
          if (!element || element === document.body) return { id: 'body', hidden: false };
          const rect = element.getBoundingClientRect();
          const cx = Math.min(Math.max(rect.left + rect.width / 2, 0), window.innerWidth - 1);
          const cy = Math.min(Math.max(rect.top + rect.height / 2, 0), window.innerHeight - 1);
          const top = document.elementFromPoint(cx, cy);
          const covered = !!top && top !== element && !element.contains(top) && !top.contains(element);
          const outside = rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth;
          const label = element.tagName.toLowerCase() + '|' + (element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 30) ?? '') + '|' + Math.round(rect.top + window.scrollY) + '|' + Math.round(rect.left);
          return { id: label, hidden: covered || outside };
        });
        if (state.id === 'body') { escaped = true; break; }
        if (seen.has(state.id)) { escaped = true; break; }
        seen.add(state.id);
        if (state.hidden) hidden.push(state.id);
      }
      expect(escaped, section.route + ' / ' + theme + ' keyboard focus must cycle out of the page').toBe(true);
      expect(hidden, section.route + ' / ' + theme + ' focus hidden by overlay or off-screen').toEqual([]);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, section.route + ' / ' + theme + ' reflow overflow').toBeLessThanOrEqual(1);
    }
  }
});
