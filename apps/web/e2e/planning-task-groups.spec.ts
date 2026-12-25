import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';

test.beforeEach(async ({ request, page }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  expect(reset.ok()).toBe(true);
  await page.clock.setFixedTime(new Date((await reset.json() as { fixtureTime: string }).fixtureTime));
});

for (const [width, height, colorScheme] of [[320, 850, 'dark'], [768, 900, 'light'], [1440, 900, 'dark']] as const) {
  test.describe(width + 'px ' + colorScheme, () => {
    test.use({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce' });

    test('keeps projected cash first and groups tools by the task the user wants to do', async ({ page, baseURL }, testInfo) => {
      const expectedOrigin = new URL(baseURL!).origin;
      const reads: string[] = [];
      const blocked: string[] = [];
      await page.route('**/*', route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== expectedOrigin || req.method() !== 'GET') {
          blocked.push(req.method() + ' ' + url.pathname);
          return route.abort();
        }
        if (url.pathname.startsWith('/api/v1/')) reads.push(url.pathname);
        return route.fallback();
      });
      await page.goto('/planning');
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      const cash = page.locator('#planning-cash-flow');
      await expect(cash.getByRole('heading', { name: 'Saldo estimado y flujo de caja' })).toBeVisible();
      await expect(cash.getByRole('button', { name: 'Calcular flujo de caja' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Pagos recurrentes detectados (1)', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Sugerencias de categoría (1)', exact: true })).toBeVisible();
      await expect(page.locator('article').filter({ has: page.getByRole('heading', { name: 'Propuestas personalizadas y simulaciones' }) })
        .getByRole('alert').filter({ hasText: 'Ruta sintética no disponible.' })).toBeVisible();
      await expect(page.getByText('Todavía no hay deudas registradas.', { exact: false })).toBeVisible();
      const domainReads = () => reads.filter(path => ['/api/v1/insights/recurring', '/api/v1/insights/category-suggestions',
        '/api/v1/budget-improvements', '/api/v1/planning/debts'].includes(path));
      expect([...domainReads()].sort()).toEqual(['/api/v1/budget-improvements', '/api/v1/insights/category-suggestions',
        '/api/v1/insights/recurring', '/api/v1/planning/debts']);
      const initialReads = [...domainReads()];
      await testInfo.attach('planning-initial-local-reads', { body: JSON.stringify(reads), contentType: 'application/json' });

      const savings = page.getByRole('region', { name: 'Revisar gastos y ahorrar', exact: true });
      const debts = page.getByRole('region', { name: 'Organizar mis deudas', exact: true });
      const income = page.getByRole('region', { name: 'Explorar más ingresos', exact: true });
      await expect(savings).toBeVisible();
      await expect(debts).toBeVisible();
      await expect(income).toBeVisible();
      const intentions = page.locator('.planning-cash-flow-page > :is(#planning-cash-flow, .planning-task-group)');
      await expect(intentions).toHaveCount(4);
      expect(await intentions.evaluateAll(nodes => nodes.map(node => node.id))).toEqual([
        'planning-cash-flow', 'planning-saving-tools', 'planning-debt-tools', 'planning-income-tools',
      ]);

      await expect(savings.getByRole('heading', { name: 'Propuestas personalizadas y simulaciones' })).toBeVisible();
      await expect(savings.getByRole('heading', { name: 'Pagos recurrentes detectados (1)', exact: true })).toBeVisible();
      await expect(savings.getByRole('heading', { name: 'Sugerencias de categoría (1)', exact: true })).toBeVisible();
      await expect(savings.getByRole('heading', { name: 'Simulación presupuestaria explicable' })).toBeVisible();
      await expect(savings.getByRole('heading', { name: 'Planifica tu ahorro en lenguaje natural' })).toBeVisible();
      await expect(savings.getByRole('alert').filter({ hasText: 'Ruta sintética no disponible.' })).toBeVisible();
      await expect(debts.getByRole('heading', { name: 'Planificador de deudas' })).toBeVisible();
      await expect(debts.getByText('Todavía no hay deudas registradas.', { exact: false })).toBeVisible();
      await expect(debts.getByText('Comparar dos revisiones hipotecarias', { exact: true })).toBeVisible();
      await expect(income.getByText('Simular ingresos extra', { exact: true })).toBeVisible();
      await expect(income.getByText('Validar una idea en 30 días', { exact: true })).toBeVisible();
      await expect(income.getByText('Preparar una conversación salarial', { exact: true })).toBeVisible();
      await expect(income.locator('#planning-extra-income')).not.toHaveAttribute('open', '');
      await expect(income.locator('#planning-salary-prep')).not.toHaveAttribute('open', '');

      const reserve = cash.getByLabel('Reserva mínima opcional (EUR)', { exact: true });
      await reserve.fill('125,00');
      const nav = page.getByRole('navigation', { name: 'En esta página' });
      await expect(nav.getByRole('link')).toHaveText([
        'Flujo de caja', 'Ahorrar', 'Sugerencias', 'Deudas', 'Ingresos extra', 'Conversación salarial',
      ]);
      for (const jump of await nav.getByRole('link').all()) {
        const bounds = (await jump.boundingBox())!;
        expect(bounds.width).toBeGreaterThanOrEqual(44);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
      }

      await nav.getByRole('link', { name: 'Ahorrar' }).press('Enter');
      await expect(page).toHaveURL(/#budget-improvements-heading$/u);
      const diagnosis = savings.getByRole('heading', { name: 'Propuestas personalizadas y simulaciones' });
      await expect(diagnosis).toBeFocused();
      await expect(diagnosis).toBeInViewport();

      await nav.getByRole('link', { name: 'Sugerencias', exact: true }).press('Enter');
      await expect(page).toHaveURL(/#planning-suggestions$/u);
      await expect(savings.locator('#planning-suggestions')).toBeFocused();

      const salaryJump = nav.getByRole('link', { name: 'Conversación salarial', exact: true });
      const salary = income.locator('#planning-salary-prep');
      await salaryJump.press('Enter');
      await expect(salary.locator('summary')).toBeFocused();
      const fact = salary.getByLabel('Hecho que puedes explicar');
      await fact.fill('Coordiné una entrega sintética');
      await salary.locator('summary').press('Enter');
      await expect(salary).not.toHaveAttribute('open', '');
      await salaryJump.press('Enter');
      await expect(fact).toHaveValue('Coordiné una entrega sintética');

      await nav.getByRole('link', { name: 'Flujo de caja', exact: true }).press('Enter');
      await expect(cash).toBeFocused();
      await expect(reserve).toHaveValue('125,00');
      expect(domainReads()).toEqual(initialReads);
      expect(blocked).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  });
}

test('the suggestions read error stays with its own tools and is not reported as an empty result', async ({ page }) => {
  await page.route(/\/api\/v1\/insights\/(?:recurring|category-suggestions)\?/u, route =>
    route.fulfill({ status: 503, json: { error: { message: 'Consulta sintética no disponible.' } } }));
  await page.setViewportSize({ width: 320, height: 850 });
  await page.goto('/planning');
  const error = page.getByRole('alert').filter({ hasText: 'Sugerencias no disponibles' });
  await expect(error).toBeVisible();
  const suggestions = page.locator('#planning-suggestions');
  await expect(suggestions.getByRole('alert')).toContainText('No se pudieron cargar las sugerencias locales.');
  await expect(suggestions.getByText('No hay candidatos recurrentes ni movimientos sin categoría', { exact: false })).toHaveCount(0);
  await expect(page.locator('#planning-cash-flow').getByRole('button', { name: 'Calcular flujo de caja' })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
