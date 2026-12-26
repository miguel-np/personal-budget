import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
test.use({ timezoneId: 'UTC' });
test.beforeEach(async ({ request, page }) => {
  const reset = await request.post(fixture + '/__test__/reset');
  expect(reset.ok()).toBe(true);
  const { fixtureTime } = await reset.json() as { fixtureTime: string };
  // Match the server's frozen date even when this test runs after UTC midnight.
  await page.clock.setFixedTime(new Date(fixtureTime));
});

test('context, evidence and decisions stay accessible on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/review');
  await page.getByRole('link', { name: 'Cambiar cuentas del análisis' }).click();
  await expect(page.getByRole('heading', { name: 'Cuentas incluidas' })).toBeFocused();
  await page.getByRole('button', { name: 'Iniciar revisión' }).click();
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeFocused();
  await expect(page.locator('.periodic-review-overview')).toContainText('Cuentas de esta revisión');
  const finding = page.locator('.intelligence-card').first();
  const evidence = finding.getByText('Ver evidencia y criterio');
  await expect(evidence).toBeVisible();
  await expect(finding.locator('.intelligence-evidence')).not.toHaveAttribute('open', '');
  await evidence.focus();
  await evidence.press('Enter');
  await expect(finding.locator('.intelligence-evidence')).toHaveAttribute('open', '');
  const action = finding.getByRole('button', { name: 'Aplazar 7 días' });
  await action.focus();
  await action.press('Enter');
  await expect(finding.getByText(/Aplazado hasta/)).toBeVisible();
  await expect(finding.getByRole('heading')).toBeFocused();
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  await page.getByRole('link', { name: 'Consultar historial' }).click();
  await expect(page.getByRole('heading', { name: 'Revisiones anteriores' })).toBeFocused();
});

test('failed regeneration keeps the previous result and its context', async ({ page }) => {
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).click();
  const overview = page.locator('.periodic-review-overview');
  await expect(overview).toBeVisible();
  const previous = await overview.locator('.review-range').innerText();
  await page.route('**/api/v1/reviews/periodic', (route) => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, json: { error: { message: 'No se pudo recalcular el periodo.' } } })
    : route.continue());
  await page.getByLabel('Fecha de referencia de la revisión').fill('2026-09-10');
  await page.getByRole('button', { name: 'Volver a generar' }).click();
  await expect(page.getByRole('alert')).toContainText('No se pudo recalcular el periodo.');
  await expect(overview.locator('.review-range')).toHaveText(previous);
  await expect(page.getByRole('heading', { name: 'Qué conviene revisar' })).toBeVisible();
});

test('a new date or period leaves the last review readable but prevents decisions on it', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/review');
  const date = page.getByLabel('Fecha de referencia de la revisión');
  const period = page.getByLabel('Periodo de revisión');
  const initialDate = await date.inputValue();
  const writes: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/v1/reviews/periodic') && request.method() !== 'GET') writes.push(request.method());
  });
  const { promise: release, resolve } = Promise.withResolvers<void>();
  await page.route('**/api/v1/reviews/periodic', async route => {
    if (route.request().method() === 'POST') await release;
    await route.continue();
  });
  const generate = page.getByRole('button', { name: 'Iniciar revisión' });
  try {
    await generate.press('Enter');
    await expect(date).toBeDisabled();
    await expect(period).toBeDisabled();
  } finally { resolve(); }
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeFocused();
  const postpone = page.getByRole('button', { name: 'Aplazar 7 días' }).first();
  await expect(postpone).toBeEnabled();

  await date.fill('2026-09-10');
  await expect(page.getByText('Estás viendo la última revisión generada.', { exact: false })).toBeVisible();
  await expect(postpone).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Qué conviene revisar' })).toBeVisible();
  expect(writes).toEqual(['POST']);
  await period.selectOption('weekly');
  await date.fill(initialDate);
  await expect(postpone).toBeDisabled();
  await period.selectOption('monthly');
  await expect(postpone).toBeEnabled();
  expect(writes).toEqual(['POST']);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a different currency prevents a misleading period variation', async ({ page }) => {
  await page.route('**/api/v1/reviews/periodic', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.comparison.summary.currency = 'USD';
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).click();
  const comparison = page.locator('.periodic-review-secondary article').filter({ hasText: 'Periodo anterior equivalente' });
  await expect(comparison).toContainText('No se muestra la variación: las divisas de los dos periodos son distintas.');
  await expect(comparison.getByText('Gastos', { exact: true })).toHaveCount(0);
});

test('monthly review does not report a period without recorded activity as zero', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/api/v1/reviews/periodic', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    Object.assign(payload.data.comparison.summary, {
      incomeMinor: 0, expenseMinor: 0, savingsMinor: 0, transactionCount: 0, unconvertedTransactionCount: 0,
    });
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeFocused();
  const comparison = page.locator('.periodic-review-secondary article').filter({ hasText: 'Periodo anterior equivalente' });
  await expect(comparison).toContainText('Periodo anterior: No hay ingresos ni gastos registrados; la ausencia de datos no equivale a cero. No se calcula la variación.');
  await expect(comparison.getByText('Gastos', { exact: true })).toHaveCount(0);
  await expect(page.locator('.periodic-review-stats')).not.toContainText('Periodo comparable:');
  await expect(page.locator('.periodic-review-stats')).not.toContainText('Periodo anterior: 0,00');
  await expect(page.getByRole('heading', { name: 'Qué conviene revisar' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('weekly review distinguishes a recorded zero from amounts with missing conversions', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  let missingConversions = 0;
  await page.route('**/api/v1/reviews/periodic', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    Object.assign(payload.data.summary, { transactionCount: 2, unconvertedTransactionCount: missingConversions });
    Object.assign(payload.data.comparison.summary, {
      incomeMinor: 0, expenseMinor: 0, savingsMinor: 0, transactionCount: 2, unconvertedTransactionCount: 0,
    });
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/review');
  await page.getByLabel('Periodo de revisión').selectOption('weekly');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  const weeklyHeading = page.getByRole('heading', { name: 'Revisión semanal', exact: true });
  await expect(weeklyHeading).toBeFocused();
  const cards = page.locator('.periodic-review-stats');
  const comparison = page.locator('.periodic-review-secondary article').filter({ hasText: 'Periodo anterior equivalente' });
  await expect(cards.getByText(/Periodo comparable: 0,00/u)).toHaveCount(2);
  await expect(comparison.getByText('Gastos', { exact: true })).toBeVisible();

  missingConversions = 1;
  await page.getByRole('button', { name: 'Volver a generar' }).press('Enter');
  await expect(page.getByText('Importes parciales: faltan conversiones.', { exact: true })).toBeVisible();
  await expect(comparison).toContainText('Hay movimientos sin convertir.');
  await expect(cards).toContainText('Tasa de ahorro: No disponible');
  await expect(comparison.getByText('Gastos', { exact: true })).toHaveCount(0);

  missingConversions = 2;
  await page.getByRole('button', { name: 'Volver a generar' }).press('Enter');
  await expect(page.getByText('No hay importes consolidados por falta de conversiones.', { exact: true })).toBeVisible();
  await expect(cards.locator('article > strong')).toHaveText(['No disponible', 'No disponible', 'No disponible']);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

function luminance(color: string): number {
  const match = /^rgb\((\d+), (\d+), (\d+)\)$/u.exec(color);
  if (!match) throw new Error('Expected an opaque computed color: ' + color);
  const channel = (value: string): number => {
    const srgb = Number(value) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(match[1]!) + 0.7152 * channel(match[2]!) + 0.0722 * channel(match[3]!);
}

test('financial review labels and values meet 4.5:1 on screen in both themes at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeFocused();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const [heading, label] of [['Presupuesto y objetivos', 'Objetivos con proyección'], ['Periodo anterior equivalente', 'Gastos']] as const) {
      const row = page.locator('.periodic-review-secondary article')
        .filter({ has: page.getByRole('heading', { name: heading, exact: true }) }).locator('.detail-line')
        .filter({ has: page.getByText(label, { exact: true }) });
      await row.scrollIntoViewIfNeeded();
      await expect(row).toBeInViewport({ ratio: 1 });
      const { foregrounds, background } = await row.evaluate((element) => ({
        foregrounds: [...element.querySelectorAll('span, strong')].map((text) => getComputedStyle(text).color),
        background: getComputedStyle(element.closest('article')!).backgroundColor,
      }));
      expect(foregrounds).toHaveLength(2);
      for (const foreground of foregrounds) {
        const a = luminance(foreground);
        const b = luminance(background);
        expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), theme + ': ' + heading + ' / ' + label + ' ' + foreground)
          .toBeGreaterThanOrEqual(4.5);
      }
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

test('review identifies comparison periods and monetary evidence when the summary and finding differ', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  let prior: string | undefined = '2026-03-31';
  let priorEnd = '2026-04-30';
  await page.route('**/api/v1/reviews/periodic', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    const review = payload.data;
    const finding = review.findings[0];
    const type = prior === undefined ? 'income-change' : 'expense-change';
    review.run.items[0].findingType = type;
    Object.assign(finding, {
      type,
      title: 'Variación sintética',
      metrics: { previousStartDate: prior, previousEndDate: priorEnd },
      evidence: [
        ['Valor del periodo actual', 40000],
        ['Valor del periodo comparable', 130000],
        ['Variación absoluta', -90000],
        ['Variación relativa (%)', -69.23],
        ['Umbral de activación', 5000],
      ].map(([label, value]) => ({ label, value, source: 'finance-core', rule: 'Evidencia sintética' })),
    });
    Object.assign(review.summary, { expenseMinor: 40000, transactionCount: 4, unconvertedTransactionCount: 0 });
    review.comparison.period = { startDate: '2026-04-01', endDate: '2026-04-30' };
    Object.assign(review.comparison.summary, { expenseMinor: 30000, transactionCount: 3, unconvertedTransactionCount: 0 });
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/review');
  await page.getByLabel('Fecha de referencia de la revisión').fill('2026-05-18');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Revisión mensual', exact: true })).toBeFocused();
  const finding = page.locator('.intelligence-card').filter({ hasText: 'Variación sintética' });
  await expect(finding).toContainText('Periodo de este hallazgo: 1 may 2026 – 31 may 2026');
  const priorLine = finding.getByText('Periodo anterior del hallazgo: 31 mar 2026 – 30 abr 2026', { exact: true });
  const control = finding.getByText('Ver evidencia y criterio');
  await control.focus();
  await control.press('Enter');
  await expect(control).toBeFocused();
  const values = finding.locator('.intelligence-evidence dd');
  await expect(values).toHaveText([/400,00\s*€/, /1300,00\s*€/, /-900,00\s*€/, '-69,23 %', /50,00\s*€/]);
  const summary = page.locator('.periodic-review-stats article').filter({ has: page.getByText('Gastos', { exact: true }) });
  await expect(summary).toContainText(/400,00\s*€/);
  await expect(summary).toContainText(/Periodo comparable: 300,00\s*€/);
  const comparison = page.locator('.periodic-review-secondary article').filter({ hasText: 'Periodo anterior equivalente' });
  await expect(comparison).toContainText('1 abr 2026 – 30 abr 2026');
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await priorLine.scrollIntoViewIfNeeded();
    await expect(priorLine).toBeInViewport({ ratio: 1 });
    const [foreground, background] = await priorLine.evaluate((element) =>
      [getComputedStyle(element).color, getComputedStyle(element.closest('article')!).backgroundColor] as const,
    );
    const a = luminance(foreground);
    const b = luminance(background);
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
  for (const [badStart, badEnd] of [['2026-02-31', '2026-04-30'], ['2026-05-01', '2026-04-30'], ['2026-03-31', '2026-05-01'], [undefined, '2026-04-30']] as const) {
    prior = badStart;
    priorEnd = badEnd;
    await page.getByRole('button', { name: 'Volver a generar' }).press('Enter');
    await expect(finding).toContainText('Periodo anterior del hallazgo: Fechas no disponibles');
  }
  await expect(finding).toContainText('Variación de ingresos');
  await expect(values.nth(1)).toHaveText(/1300,00\s*€/);
});


test('review evidence uses the financial units of the finding', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const evidence = (label: string, value: string | number) => ({ label, value, source: 'finance-core', rule: 'Evidencia sintética' });
  const cases = [
    { type: 'financial-anomaly', kind: 'category-change', currency: 'KWD', evidence: [evidence('Valor observado en el periodo', 12345), evidence('Umbral de activación', 5000), evidence('Observaciones históricas válidas', 5)], values: [/123,45\s*KWD/u, /50,00\s*KWD/u, '5'] },
    { type: 'financial-anomaly', kind: 'frequency-change', currency: 'EUR', evidence: [evidence('Umbral de activación', 3), evidence('Operaciones del periodo', 12)], values: ['3', '12'] },
    { type: 'pending-categorization', kind: '', currency: 'GBP', evidence: [evidence('Entrada sin categoría', 9876)], values: [/98,76\s*GBP/u] },
    { type: 'financial-anomaly', kind: 'repeated-small-charges', currency: 'EUR', evidence: [evidence('Límite por cargo', 1000)], values: [/10,00\s*€/u] },
  ] as const;
  let selected = 0;
  await page.route('**/api/v1/reviews/periodic', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    const { type, kind, currency, evidence: items } = cases[selected]!;
    const finding = payload.data.findings[0];
    payload.data.run.items[0].findingType = type;
    Object.assign(finding, { type, currency, title: 'Evidencia sintética', metrics: { anomalyKind: kind }, evidence: items });
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/review');
  const card = page.locator('.intelligence-card').filter({ has: page.getByRole('heading', { name: 'Evidencia sintética', exact: true }) });
  for (const [index, item] of cases.entries()) {
    selected = index;
    await page.getByRole('button', { name: index === 0 ? 'Iniciar revisión' : 'Volver a generar' }).press('Enter');
    await expect(card).toBeVisible();
    const detail = card.getByText('Ver evidencia y criterio', { exact: true });
    if (await detail.locator('..').getAttribute('open') === null) await detail.press('Enter');
    await expect(card.locator('.intelligence-evidence dd')).toHaveText([...item.values]);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

test('review evidence uses the selected regional number format', async ({ page }) => {
  await page.route('**/api/v1/preferences/app', async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    await route.fulfill({ response, json: { ...payload, data: { ...payload.data, locale: 'en-GB' } } });
  });
  await page.route('**/api/v1/reviews/periodic', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    const finding = payload.data.findings[0];
    payload.data.run.items[0].findingType = 'expense-change';
    Object.assign(finding, { type: 'expense-change', title: 'Evidencia regional', currency: 'EUR', evidence: [
      { label: 'Valor del periodo actual', value: 12345, source: 'finance-core', rule: 'Evidencia sintética' },
      { label: 'Variación relativa (%)', value: 12.34, source: 'finance-core', rule: 'Evidencia sintética' },
    ] });
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  const card = page.locator('.intelligence-card').filter({ has: page.getByRole('heading', { name: 'Evidencia regional', exact: true }) });
  await card.getByText('Ver evidencia y criterio', { exact: true }).press('Enter');
  await expect(card.locator('.intelligence-evidence dd')).toHaveText(['€123.45', '12.34 %']);
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
});

test('does not count missing findings as gone on an open monthly review', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  let complete = false;
  let reviews = 0;
  await page.route('**/api/v1/reviews/periodic', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    reviews += 1;
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.period.complete = complete;
    payload.data.comparisonToPreviousReview = {
      previousReview: { startDate: '2026-03-01', endDate: '2026-03-31', generatedAt: '2026-04-02T09:00:00Z', status: 'completed' },
      newFindingCount: 2, repeatedFindingCount: 1, changedEvidenceCount: 1, noLongerPresentCount: 4,
    };
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/review');
  await page.getByLabel('Fecha de referencia de la revisión').fill('2026-04-16');
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  const comparison = page.locator('.periodic-review-secondary article')
    .filter({ has: page.getByRole('heading', { name: 'Última revisión comparable', exact: true }) });
  const undetected = comparison.getByText('No detectados en este periodo', { exact: true });
  const pending = comparison.getByText('El periodo sigue abierto: no se muestra cuántos hallazgos anteriores no se han detectado todavía.');
  await expect(pending).toBeVisible();
  await expect(undetected).toHaveCount(0);
  await expect(comparison.getByText('Hallazgos nuevos', { exact: true }).locator('+ strong')).toHaveText('2');
  await expect(comparison.getByText('Hallazgos repetidos', { exact: true }).locator('+ strong')).toHaveText('1');
  expect(reviews).toBe(1);

  complete = true;
  await page.getByRole('button', { name: 'Volver a generar' }).press('Enter');
  await expect(undetected.locator('+ strong')).toHaveText('4');
  await expect(pending).toHaveCount(0);
  expect(reviews).toBe(2);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

for (const status of [200, 503] as const) {
  test('a separate history response does not move keyboard focus, HTTP ' + status, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 667 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const calls: string[] = [];
    const otherWrites: string[] = [];
    let posts = 0;
    let reads = 0;
    const endpoint = '/api/v1/reviews/periodic';
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin !== new URL(baseURL!).origin || (request.method() !== 'GET' && url.pathname !== endpoint)) {
        otherWrites.push(request.method() + ' ' + url.pathname);
      }
    });
    await page.route('**' + endpoint, async (route) => {
      const method = route.request().method();
      calls.push(method);
      if (method === 'POST' && ++posts === 1 && status === 503) {
        return route.fulfill({ status: 503, json: { error: { message: 'No se pudo generar la revisión.' } } });
      }
      if (method === 'GET' && ++reads === 2) {
        waiting.resolve();
        await release.promise;
        if (status === 503) {
          return route.fulfill({ status, json: { error: { message: 'El historial no está disponible.' } } });
        }
      }
      return route.fallback();
    });

    await page.goto('/review');
    await expect(page.getByText('Todavía no hay revisiones guardadas.')).toBeVisible();
    const regenerate = page.getByRole('button', { name: 'Volver a generar' });
    const overview = page.getByRole('heading', { name: 'Revisión mensual', exact: true });
    const destination = status === 200
      ? page.getByRole('heading', { name: 'Revisiones anteriores' })
      : page.getByRole('heading', { name: 'Resumen financiero', exact: true });
    try {
      await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
      if (status === 503) {
        const failed = page.getByRole('alert').filter({ hasText: 'No se ha podido generar la revisión' });
        await failed.getByRole('button', { name: 'Reintentar', exact: true }).press('Enter');
      }
      await waiting.promise;
      await expect(page.getByRole('status').filter({ hasText: 'Revisión generada.' })).toBeVisible();
      await expect(overview).toBeVisible();
      await page.getByRole('link', { name: status === 200 ? 'Consultar historial' : 'Ver resumen financiero' }).press('Enter');
      await expect(destination).toBeFocused();
    } finally {
      release.resolve();
    }
    await expect(regenerate).toBeEnabled();
    if (status === 503) {
      await expect(page.getByRole('alert')).toContainText('El historial no está disponible.');
    } else {
      await expect(page.locator('.periodic-review-history-row')).toHaveCount(1);
    }
    await expect(destination).toBeFocused();

    await regenerate.press('Enter');
    await expect(overview).toBeFocused();
    expect(calls).toEqual(status === 200 ? ['GET', 'POST', 'GET', 'POST', 'GET'] : ['GET', 'POST', 'POST', 'GET', 'POST', 'GET']);
    expect(otherWrites).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}

test('opens the monthly review from the mobile balance and follows its dated steps by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/?startDate=2025-03-01&endDate=2025-03-31');
  const lead = page.getByRole('article', { name: 'Balance del periodo' });
  await lead.getByRole('link', { name: 'Revisar el mes' }).press('Enter');
  await expect(page).toHaveURL('/review?month=2025-03');
  await page.route('**/api/v1/reviews/periodic', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.summary.unconvertedTransactionCount = 1;
    await route.fulfill({ response, json: payload });
  });
  await page.getByRole('button', { name: 'Iniciar revisión' }).press('Enter');
  const steps = page.getByRole('region', { name: 'Pasos para revisar el mes' });
  await expect(steps).toContainText('Mes finalizado');
  await steps.getByRole('link', { name: 'Ver cobertura del mes' }).press('Enter');
  await expect(page.locator('#review-financial-summary')).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const transactionRead = page.waitForRequest(request => request.url().includes('/api/v1/transactions?') &&
    new URL(request.url()).searchParams.get('uncategorized') === 'true');
  await steps.getByRole('button', { name: 'Ver movimientos sin categoría' }).press('Enter');
  const params = new URL((await transactionRead).url()).searchParams;
  expect(params.get('startDate')).toBe('2025-03-01');
  expect(params.get('endDate')).toBe('2025-03-31');
});
