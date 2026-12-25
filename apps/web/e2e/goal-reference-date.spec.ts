import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const targetDate = '2027-06-30';
const baseGoal = {
  id: '36ed28bf-1203-45a6-a67f-9fbe09ac1033', name: 'Fondo de estudio',
  targetAmountMinor: 10_000, initialAmountMinor: 2_500, monthlyContributionMinor: 1_000,
  targetDate, monthlyIncomeMinor: 100_000, monthlyExpenseMinor: 40_000,
  currency: 'EUR', scope: { mode: 'all', accountIds: [] }, status: 'active',
  scopeMatches: true, currencyMatches: true, updatedAt: '2026-10-01', planningWarnings: [],
};
const projection = {
  isEstimate: true, currency: 'EUR', targetDate, progressPercent: 25, projectedProgressPercent: 75,
  projectedBalanceMinor: 7_500, targetAmountMinor: 10_000, requiredMonthlyContributionMinor: 1_500,
  achievableUnderCashFlow: true, goalReachedInitially: false, estimatedCompletionDate: null,
  months: 5, maximumAchievableBalanceMinor: 10_000, warnings: [], assumptions: ['Historial local'], monthlyProjection: [],
};

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

async function showGoal(page: Page, asOfDate?: unknown) {
  const writes: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.route(/\/api\/v1\/planning\?month=/u, async route => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.asOfDate = '2027-01-02';
    payload.data.goals = [{ ...baseGoal, projection: { ...projection, ...(asOfDate === undefined ? {} : { asOfDate }) } }];
    await route.fulfill({ response, json: payload });
  });
  await page.clock.setFixedTime(new Date('2027-01-02T12:00:00Z'));
  await page.goto('/goals');
  const card = page.locator('.goal-card').filter({ has: page.getByRole('heading', { name: baseGoal.name, exact: true }) });
  await expect(card.locator('.goal-primary-metrics dt')).toHaveText(['Ahorro inicial registrado', 'Aportación prevista al mes', /Estimación para .*jun 2027/u]);
  await expect(card.locator('.goal-primary-metrics dd')).toHaveText([/25,00\s*€/u, /10,00\s*€/u, /75,00\s*€/u]);
  return { card, writes };
}

test('the goal shows its actual calculation reference date separately from the target and current date', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const { card, writes } = await showGoal(page, '2026-12-24');
  const reference = card.getByText('Fecha de cálculo: 24 dic 2026', { exact: true });
  await expect(reference).toBeVisible();
  await expect(card.getByText(/Estimación para .*jun 2027/u)).toBeVisible();
  await expect(card.getByText(/Fecha de cálculo: .*ene 2027/u)).toHaveCount(0);
  await expect(card.getByText('La estimación no es una garantía.', { exact: true })).toBeVisible();
  for (const [width, theme] of [[320, 'light'], [768, 'dark'], [1280, 'light']] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await expect(reference).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  expect(writes).toEqual([]);
});

for (const [label, asOfDate] of [['missing', undefined], ['invalid', '2026-02-31']] as const) {
  test('the goal does not fabricate a calculation reference date when it is ' + label, async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const { card, writes } = await showGoal(page, asOfDate);
    await expect(card.getByText('Fecha de cálculo no disponible.', { exact: true })).toBeVisible();
    await expect(card.getByText(/Fecha de cálculo:/u)).toHaveCount(0);
    await expect(card).not.toContainText('2026-02-31');
    await expect(card.getByText(/Estimación para .*jun 2027/u)).toBeVisible();
    expect(writes).toEqual([]);
  });
}
