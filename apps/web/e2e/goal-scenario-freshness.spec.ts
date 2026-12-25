import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:3000';
const goalId = '36ed28bf-1203-45a6-a67f-9fbe09ac1033';
const commitmentId = 'editorial-commitment';
const scenarioPath = '/api/v1/planning/goals/' + goalId + '/simulate';
const commitmentPath = '/api/v1/planning/commitments/' + commitmentId + '/status';
const goal = {
  id: goalId, name: 'Fondo de estudio', targetAmountMinor: 10_000, initialAmountMinor: 2_500,
  monthlyContributionMinor: 1_000, targetDate: '2099-12-01', monthlyIncomeMinor: 100_000, monthlyExpenseMinor: 40_000,
  currency: 'EUR', scope: { mode: 'all', accountIds: [] }, status: 'active', scopeMatches: true, currencyMatches: true,
  updatedAt: '2026-10-01', planningWarnings: [],
};
const projection = {
  isEstimate: true, currency: 'EUR', asOfDate: '2026-12-24', progressPercent: 25, projectedProgressPercent: 75,
  projectedBalanceMinor: 7_500, targetAmountMinor: 10_000, requiredMonthlyContributionMinor: 1_500,
  achievableUnderCashFlow: true, goalReachedInitially: false, estimatedCompletionDate: null,
  targetDate: goal.targetDate, months: 5, maximumAchievableBalanceMinor: 10_000,
  warnings: [], assumptions: ['Historial local'], monthlyProjection: [],
};
const commitment = {
  id: commitmentId, title: 'Gasto previsto', amountMinor: 25_000, date: '2099-11-01',
  direction: 'expense', frequency: 'monthly', notes: '', currency: 'EUR',
  scopeMatches: true, currencyMatches: true, status: 'paused',
};

test.beforeEach(async ({ request }) => { await request.post(fixture + '/__test__/reset'); });

for (const balanceChanges of [true, false]) {
  test('a changed commitment invalidates the scenario even when the baseline ' + (balanceChanges ? 'changes' : 'stays equal'), async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    let activeCommitment = false;
    const writes: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/v1/planning/') && request.method() !== 'GET') writes.push(request.method() + ' ' + path);
    });
    await page.route(/\/api\/v1\/planning\?month=/u, async route => {
      const response = await route.fetch();
      const payload = await response.json();
      payload.data.goals = [{ ...goal, projection: { ...projection,
        projectedBalanceMinor: activeCommitment && balanceChanges ? 5_000 : 7_500,
        projectedProgressPercent: activeCommitment && balanceChanges ? 50 : 75,
      } }];
      payload.data.commitments = [{ ...commitment, status: activeCommitment ? 'active' : 'paused' }];
      await route.fulfill({ response, json: payload });
    });
    await page.route('**' + commitmentPath, async route => {
      expect(route.request().method()).toBe('PATCH');
      expect(route.request().postDataJSON()).toEqual({ status: 'active' });
      activeCommitment = true;
      await route.fulfill({ json: { data: { ...commitment, status: 'active' } } });
    });
    await page.route('**' + scenarioPath, async route => {
      expect(route.request().method()).toBe('POST');
      await route.fulfill({ json: { data: { saved: false, label: 'Escenario sintético', inputs: route.request().postDataJSON(),
        projection: { ...projection, projectedBalanceMinor: activeCommitment ? 6_000 : 9_750 },
      } } });
    });
    await page.goto('/goals');
    const card = page.locator('.goal-card').filter({ has: page.getByRole('heading', { name: goal.name, exact: true }) });
    await expect(card.locator('.goal-primary-metrics dd').last()).toHaveText(/75,00\s*€/u);
    await card.getByText('Ver evolución mensual y supuestos', { exact: true }).press('Enter');
    const scenario = card.getByRole('region', { name: 'Comparar otro escenario de ' + goal.name });
    const contribution = scenario.getByRole('textbox', { name: 'Aportación mensual (EUR)', exact: true });
    await contribution.fill('15,50');
    await scenario.getByRole('button', { name: 'Comparar escenario' }).press('Enter');
    await expect(scenario.getByText('Escenario sin guardar', { exact: true })).toBeVisible();
    await expect(scenario.locator('.scenario-result-custom strong')).toHaveText(/97,50\s*€/u);
    await expect(scenario.locator('.scenario-difference')).toContainText(/22,50\s*€/u);

    const commitmentCard = page.locator('.commitment-card').filter({ has: page.getByRole('heading', { name: commitment.title, exact: true }) });
    await commitmentCard.getByRole('button', { name: 'Reanudar' }).click();
    await expect(commitmentCard.getByRole('button', { name: 'Pausar' })).toBeVisible();
    // Same goal id and updatedAt; the commitment changes even if the baseline amount is identical.
    await expect(card.locator('.goal-primary-metrics dd').last()).toHaveText(balanceChanges ? /50,00\s*€/u : /75,00\s*€/u);
    await expect(scenario.getByText('Escenario sin guardar', { exact: true })).toHaveCount(0);
    await expect(contribution).toHaveValue('15,50');
    await expect(scenario.getByText(/Vuelve a comparar/u)).toBeVisible();
    expect(writes).toEqual(['POST ' + scenarioPath, 'PATCH ' + commitmentPath]);

    await scenario.getByRole('button', { name: 'Comparar escenario' }).press('Enter');
    await expect(scenario.locator('.scenario-result-custom strong')).toHaveText(/60,00\s*€/u);
    await expect(scenario.locator('.scenario-difference')).toContainText(balanceChanges ? /10,00\s*€/u : /−15,00\s*€/u);
    expect(writes).toEqual(['POST ' + scenarioPath, 'PATCH ' + commitmentPath, 'POST ' + scenarioPath]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}

test('a late goal scenario response cannot restore an obsolete comparison after the planning context changes', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  let activeCommitment = false;
  let compareCount = 0;
  let begin!: () => void;
  let release!: () => void;
  let finish!: () => void;
  const begun = new Promise<void>(resolve => { begin = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const finished = new Promise<void>(resolve => { finish = resolve; });
  await page.route(/\/api\/v1\/planning\?month=/u, async route => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.data.goals = [{ ...goal, projection: { ...projection,
      projectedBalanceMinor: activeCommitment ? 5_000 : 7_500,
      projectedProgressPercent: activeCommitment ? 50 : 75,
    } }];
    payload.data.commitments = [{ ...commitment, status: activeCommitment ? 'active' : 'paused' }];
    await route.fulfill({ response, json: payload });
  });
  await page.route('**' + commitmentPath, async route => {
    activeCommitment = true;
    await route.fulfill({ json: { data: { ...commitment, status: 'active' } } });
  });
  await page.route('**' + scenarioPath, async route => {
    const count = ++compareCount;
    const projectedBalanceMinor = activeCommitment ? 6_000 : 9_750;
    const body = { data: { saved: false, label: 'Escenario sintético', inputs: route.request().postDataJSON(),
      projection: { ...projection, projectedBalanceMinor },
    } };
    if (count === 1) {
      begin();
      await held;
      try { await route.fulfill({ json: body }); }
      catch (error) { if (!route.request().failure()) throw error; }
      finally { finish(); }
    } else await route.fulfill({ json: body });
  });
  try {
    await page.goto('/goals');
    const card = page.locator('.goal-card').filter({ has: page.getByRole('heading', { name: goal.name, exact: true }) });
    await expect(card.locator('.goal-primary-metrics dd').last()).toHaveText(/75,00\s*€/u);
    await card.getByText('Ver evolución mensual y supuestos', { exact: true }).press('Enter');
    const scenario = card.getByRole('region', { name: 'Comparar otro escenario de ' + goal.name });
    const contribution = scenario.getByRole('textbox', { name: 'Aportación mensual (EUR)', exact: true });
    await contribution.fill('15,50');
    await scenario.getByRole('button', { name: 'Comparar escenario' }).press('Enter');
    await begun;
    await expect(scenario.getByRole('button', { name: 'Calculando…' })).toBeDisabled();

    await page.locator('.commitment-card').getByRole('button', { name: 'Reanudar' }).click();
    await expect(card.locator('.goal-primary-metrics dd').last()).toHaveText(/50,00\s*€/u);
    release();
    await finished;
    await expect(scenario.getByRole('button', { name: 'Comparar escenario' })).toBeEnabled();
    await expect(scenario.getByText('Escenario sin guardar', { exact: true })).toHaveCount(0);
    await expect(contribution).toHaveValue('15,50');
    expect(compareCount).toBe(1);
    await scenario.getByRole('button', { name: 'Comparar escenario' }).press('Enter');
    await expect(scenario.locator('.scenario-result-custom strong')).toHaveText(/60,00\s*€/u);
    expect(compareCount).toBe(2);
  } finally { release(); }
});
