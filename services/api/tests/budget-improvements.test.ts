import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BudgetCategory, BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';

const accounts = [
  { id: 'account-1', name: 'Cuenta corriente', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 200_000 },
];
const categories: readonly BudgetCategory[] = [
  { id: 'salary', name: 'Salario', groupId: 'income', isIncome: true },
  { id: 'food', name: 'Alimentación', groupId: 'spend', isIncome: false },
];
const transactions: readonly BudgetTransaction[] = [
  { id: 'income-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-01', amount: 200_000, category: 'salary' },
  { id: 'expense-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-02', amount: -10_000, category: 'food' },
  { id: 'transfer-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-02', amount: -50_000, transfer_id: 'transfer-pair' },
];

function createRepository(overrides: Partial<BudgetRepository> = {}): BudgetRepository {
  return {
    isConfigured: true,
    listAccounts: vi.fn(async () => accounts),
    listCategories: vi.fn(async () => categories),
    listTransactions: vi.fn(async () => transactions),
    ...overrides,
  };
}

const config: AppConfig = {
  environment: 'test', host: '127.0.0.1', port: 3000,
  apiMaxInFlightRequests: 96, logLevel: 'silent',
  actualServerURL: 'http://127.0.0.1:5006', actualDataDir: './.local/actual-api',
  ollamaBaseURL: 'http://127.0.0.1:11434', aiEnabled: false, aiCategoryClassificationEnabled: false, aiCategoryClassificationIncludePayee: true, ollamaTimeoutMs: 120_000, aiMaxContextChars: 4_000,
  webSearchEnabled: false, webSearchBaseURL: 'http://127.0.0.1:8080', webSearchTimeoutMs: 8_000,
  webSearchMaxResults: 5, webSearchMaxQueryChars: 300, webSearchMaxResponseBytes: 131_072,
  budgetCurrency: 'EUR', allowedOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
};
const openApps: Array<{ close: () => Promise<void> }> = [];
const temporaryDirectories: string[] = [];

function todayInProcessTimeZone(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const value = (type: 'year' | 'month' | 'day') => parts.find((item) => item.type === type)?.value ?? '';
  return value('year') + '-' + value('month') + '-' + value('day');
}

function plusDays(date: string, days: number): string {
  const result = new Date(date + 'T00:00:00.000Z');
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function freezeBudgetImprovementClock(): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'));
}

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  vi.useRealTimers();
});

async function createTestApp(repository: BudgetRepository, appConfig: AppConfig = config) {
  const app = await buildApp({ repository, config: appConfig, logger: false });
  openApps.push(app);
  return app;
}

describe('budget improvements integration', () => {
  it('creates proposals from completed-month Actual budget evidence and preserves protected classifications', async () => {
    freezeBudgetImprovementClock();
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-improvement-evidence-'));
    temporaryDirectories.push(directory);
    const expenseCategories: BudgetCategory[] = [
      ...categories,
      { id: 'variable', name: 'Gasto variable', groupId: 'spend', isIncome: false },
      { id: 'protected-spend', name: 'Gasto protegido', groupId: 'spend', isIncome: false },
    ];
    const historical: BudgetTransaction[] = [
      { id: 'variable-aug', account: 'account-1', currencyCode: 'EUR', date: '2026-08-15', amount: -10_000, category: 'variable' },
      { id: 'variable-sep', account: 'account-1', currencyCode: 'EUR', date: '2026-09-15', amount: -10_000, category: 'variable' },
      { id: 'variable-oct', account: 'account-1', currencyCode: 'EUR', date: '2026-10-15', amount: -15_000, category: 'variable' },
      { id: 'protected-aug', account: 'account-1', currencyCode: 'EUR', date: '2026-08-16', amount: -20_000, category: 'protected-spend' },
      { id: 'protected-sep', account: 'account-1', currencyCode: 'EUR', date: '2026-09-16', amount: -20_000, category: 'protected-spend' },
      { id: 'protected-oct', account: 'account-1', currencyCode: 'EUR', date: '2026-10-16', amount: -30_000, category: 'protected-spend' },
    ];
    const repository = Object.assign(createRepository({
      listCategories: vi.fn(async () => expenseCategories),
      listTransactions: vi.fn(async (accountId: string) => accountId === 'account-1' ? [...transactions, ...historical] : []),
    }), {
      getBudgetMonth: vi.fn(async (month: string) => ({
        month,
        categoryGroups: [{
          id: 'spend', name: 'Gastos', is_income: false,
          categories: [
            { id: 'variable', name: 'Gasto variable', budgeted: 10_000, spent: -15_000, balance: -5_000 },
            { id: 'protected-spend', name: 'Gasto protegido', budgeted: 20_000, spent: -30_000, balance: -10_000 },
          ],
        }],
        totalBudgeted: 30_000, totalSpent: -45_000, totalBalance: -15_000,
      })),
      getBudgetAllocations: vi.fn(async () => [
        { categoryId: 'variable', amountMinor: 10_000 },
        { categoryId: 'protected-spend', amountMinor: 20_000 },
      ]),
    }) as BudgetRepository;
    const app = await createTestApp(repository, { ...config, actualDataDir: directory });
    const goalCreation = await app.inject({
      method: 'POST', url: '/api/v1/planning/goals',
      payload: {
        name: 'Fondo de emergencia', targetAmountMinor: 500_000, initialAmountMinor: 100_000,
        monthlyContributionMinor: 20_000, targetDate: plusDays(todayInProcessTimeZone(), 180),
      },
    });
    expect(goalCreation.statusCode).toBe(201);
    const saved = await app.inject({
      method: 'PUT', url: '/api/v1/budget-improvements/preferences',
      payload: {
        goal: 'reach_savings_goal',
        categories: [
          { categoryId: 'variable', classification: 'flexible' },
          { categoryId: 'protected-spend', classification: 'protected' },
        ],
      },
    });
    expect(saved.statusCode).toBe(200);
    const response = await app.inject({ method: 'GET', url: '/api/v1/budget-improvements?periodMonths=3' });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.baseline.startDate).toBe('2026-08-01');
    expect(response.json().data.baseline.endDate).toBe('2026-10-31');
    expect(response.json().data.proposals).toHaveLength(1);
    expect(response.json().data.proposals[0]).toMatchObject({
      categoryId: 'variable',
      evidence: { signal: 'budget_overrun', budgetedMinor: 10_000, budgetSpentMinor: 15_000 },
    });
    expect(response.json().data.proposals[0].assumptions.join(' ')).toContain('No equivale necesariamente al exceso presupuestario');
    expect(response.json().data.proposals[0]).toMatchObject({
      priorityRank: 1, goalImpact: { goalName: 'Fondo de emergencia' },
    });
    expect(response.json().data.proposals[0].priorityReason).toContain('Fondo de emergencia');
    expect(response.json().data.proposals.some((proposal: { categoryId: string }) => proposal.categoryId === 'protected-spend')).toBe(false);

    const simulation = await app.inject({
      method: 'POST', url: '/api/v1/budget-improvements/simulate',
      payload: { periodMonths: 3, reductions: [{ categoryId: 'variable', reductionPercent: 10 }] },
    });
    expect(simulation.statusCode).toBe(200);
    expect(simulation.json().data.goalImpacts).toContainEqual(expect.objectContaining({
      goalId: goalCreation.json().data.id, goalName: 'Fondo de emergencia',
      scenarioMonthlyContributionMinor: expect.any(Number), projectedBalanceIncreaseMinor: expect.any(Number),
    }));
    const goalImpact = simulation.json().data.goalImpacts[0];
    expect(goalImpact.scenarioMonthlyContributionMinor).toBeGreaterThan(goalImpact.baselineMonthlyContributionMinor);
    expect(goalImpact.estimatedMonthlySavingsAllocatedMinor).toBe(simulation.json().data.simulation.estimatedMonthlySavingsMinor);
    expect(goalImpact.scenarioProjectedBalanceMinor).toBeGreaterThan(goalImpact.baselineProjectedBalanceMinor);
    expect(simulation.json().data.comparison).toMatchObject({
      referenceStartDate: '2026-08-01', referenceEndDate: '2026-10-31',
      improvementMonthlyMinor: simulation.json().data.simulation.estimatedMonthlySavingsMinor,
    });

    const proposalId = response.json().data.proposals[0].id as string;
    for (const decisionStatus of ['accepted', 'postponed', 'rejected'] as const) {
      const decision = await app.inject({
        method: 'PATCH', url: '/api/v1/budget-improvements/decisions',
        payload: { proposalId, status: decisionStatus, periodMonths: 3 },
      });
      expect(decision.statusCode).toBe(200);
      expect(decision.json().data).toMatchObject({ proposalId, status: decisionStatus });
    }
    const withDecision = await app.inject({ method: 'GET', url: '/api/v1/budget-improvements?periodMonths=3' });
    expect(withDecision.json().data.decisions).toContainEqual(expect.objectContaining({ proposalId, status: 'rejected' }));
    const stalePeriodDecision = await app.inject({
      method: 'PATCH', url: '/api/v1/budget-improvements/decisions',
      payload: { proposalId, status: 'accepted', periodMonths: 12 },
    });
    expect(stalePeriodDecision.statusCode).toBe(409);

    const scenario = await app.inject({
      method: 'POST', url: '/api/v1/budget-improvements/scenarios',
      payload: { name: 'Ahorro variable', periodMonths: 3, reductions: [{ categoryId: 'variable', reductionPercent: 10 }] },
    });
    expect(scenario.statusCode).toBe(201);
    const scenarioId = scenario.json().data.id as string;
    const withScenario = await app.inject({ method: 'GET', url: '/api/v1/budget-improvements?periodMonths=3' });
    expect(withScenario.json().data.scenarios).toContainEqual(expect.objectContaining({
      id: scenarioId, name: 'Ahorro variable', comparisonStatus: 'comparable',
      comparison: expect.objectContaining({
        baselineMonthlySavingsMinor: expect.any(Number),
        estimatedMonthlySavingsMinor: expect.any(Number),
        projectedMonthlySavingsMinor: expect.any(Number),
      }),
    }));
    const differentPeriod = await app.inject({ method: 'GET', url: '/api/v1/budget-improvements?periodMonths=6' });
    expect(differentPeriod.json().data.scenarios).toContainEqual(expect.objectContaining({
      id: scenarioId, comparisonStatus: 'different_period', comparison: null,
    }));
    const selectedScope = await app.inject({
      method: 'PUT', url: '/api/v1/preferences/accounts',
      payload: { mode: 'selected', accountIds: ['account-1'] },
    });
    expect(selectedScope.statusCode).toBe(200);
    const differentScope = await app.inject({ method: 'GET', url: '/api/v1/budget-improvements?periodMonths=3' });
    expect(differentScope.json().data.scenarios).toContainEqual(expect.objectContaining({
      id: scenarioId, comparisonStatus: 'different_scope', comparison: null,
    }));
    const removed = await app.inject({ method: 'DELETE', url: '/api/v1/budget-improvements/scenarios/' + scenarioId });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().data.deleted).toBe(true);
    const afterDelete = await app.inject({ method: 'GET', url: '/api/v1/budget-improvements?periodMonths=3' });
    expect(afterDelete.json().data.scenarios.some((item: { id: string }) => item.id === scenarioId)).toBe(false);
  })

  it('prioritizes proposals by the selected budget improvement goal', async () => {
    freezeBudgetImprovementClock();
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-goal-priority-'));
    temporaryDirectories.push(directory);
    const expenseCategories: BudgetCategory[] = [
      ...categories,
      { id: 'variable-trend', name: 'Gasto variable con aumento', groupId: 'spend', isIncome: false },
      { id: 'budget-overrun', name: 'Categoría con exceso', groupId: 'spend', isIncome: false },
    ];
    const historical: BudgetTransaction[] = [
      { id: 'trend-aug', account: 'account-1', currencyCode: 'EUR', date: '2026-08-10', amount: -10_000, category: 'variable-trend' },
      { id: 'trend-sep', account: 'account-1', currencyCode: 'EUR', date: '2026-09-10', amount: -10_000, category: 'variable-trend' },
      { id: 'trend-oct', account: 'account-1', currencyCode: 'EUR', date: '2026-10-10', amount: -15_000, category: 'variable-trend' },
      { id: 'overrun-aug', account: 'account-1', currencyCode: 'EUR', date: '2026-08-11', amount: -10_000, category: 'budget-overrun' },
      { id: 'overrun-sep', account: 'account-1', currencyCode: 'EUR', date: '2026-09-11', amount: -10_000, category: 'budget-overrun' },
      { id: 'overrun-oct', account: 'account-1', currencyCode: 'EUR', date: '2026-10-11', amount: -10_000, category: 'budget-overrun' },
    ];
    const repository = Object.assign(createRepository({
      listCategories: vi.fn(async () => expenseCategories),
      listTransactions: vi.fn(async (accountId: string) => accountId === 'account-1' ? [...transactions, ...historical] : []),
    }), {
      getBudgetMonth: vi.fn(async (month: string) => ({
        month,
        categoryGroups: [{
          id: 'spend', name: 'Gastos', is_income: false,
          categories: [
            { id: 'variable-trend', name: 'Gasto variable con aumento', budgeted: 20_000, spent: -15_000, balance: 5_000 },
            { id: 'budget-overrun', name: 'Categoría con exceso', budgeted: 5_000, spent: -10_000, balance: -5_000 },
          ],
        }],
        totalBudgeted: 25_000, totalSpent: -25_000, totalBalance: 0,
      })),
      getBudgetAllocations: vi.fn(async () => [
        { categoryId: 'variable-trend', amountMinor: 20_000 },
        { categoryId: 'budget-overrun', amountMinor: 5_000 },
      ]),
    }) as BudgetRepository;
    const app = await createTestApp(repository, { ...config, actualDataDir: directory });
    const saved = await app.inject({
      method: 'PUT', url: '/api/v1/budget-improvements/preferences',
      payload: {
        goal: 'reduce_variable_spending',
        categories: [
          { categoryId: 'variable-trend', classification: 'flexible' },
          { categoryId: 'budget-overrun', classification: 'flexible' },
        ],
      },
    });
    expect(saved.statusCode).toBe(200);
    const response = await app.inject({ method: 'GET', url: '/api/v1/budget-improvements?periodMonths=3' });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.proposals.map((proposal: { categoryId: string }) => proposal.categoryId)).toEqual([
      'variable-trend', 'budget-overrun',
    ]);
    expect(response.json().data.proposals[0]).toMatchObject({
      priorityRank: 1, evidence: { signal: 'recent_increase' },
    });
    expect(response.json().data.proposals[1]).toMatchObject({
      priorityRank: 2, evidence: { signal: 'budget_overrun' },
    });
  })

  it('keeps net refunds signed and withholds proposals for an uncovered month', async () => {
    freezeBudgetImprovementClock();
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-improvement-refunds-'));
    temporaryDirectories.push(directory);
    const refundCategory: BudgetCategory = { id: 'refunds', name: 'Compras reembolsadas', groupId: 'spend', isIncome: false };
    const historical: BudgetTransaction[] = [
      { id: 'refunds-aug-expense', account: 'account-1', currencyCode: 'EUR', date: '2026-08-10', amount: -10_000, category: 'refunds' },
      { id: 'refunds-sep-expense', account: 'account-1', currencyCode: 'EUR', date: '2026-09-10', amount: -10_000, category: 'refunds' },
      { id: 'refunds-oct-expense', account: 'account-1', currencyCode: 'EUR', date: '2026-10-10', amount: -15_000, category: 'refunds' },
      { id: 'refunds-oct-refund', account: 'account-1', currencyCode: 'EUR', date: '2026-10-20', amount: 30_000, category: 'refunds' },
    ];
    let rows = [...transactions, ...historical];
    let spent = 15_000;
    const repository = Object.assign(createRepository({
      listCategories: vi.fn(async () => [...categories, refundCategory]),
      listTransactions: vi.fn(async (accountId: string) => accountId === 'account-1' ? rows : []),
    }), {
      getBudgetMonth: vi.fn(async (month: string) => ({
        month,
        categoryGroups: [{
          id: 'spend', name: 'Gastos', is_income: false,
          categories: [{ id: 'refunds', name: 'Compras reembolsadas', budgeted: 10_000, spent, balance: 10_000 + spent }],
        }],
        totalBudgeted: 10_000, totalSpent: spent, totalBalance: 10_000 + spent,
      })),
      getBudgetAllocations: vi.fn(async () => [{ categoryId: 'refunds', amountMinor: 10_000 }]),
    }) as BudgetRepository;
    const app = await createTestApp(repository, { ...config, actualDataDir: directory });
    const saved = await app.inject({
      method: 'PUT', url: '/api/v1/budget-improvements/preferences',
      payload: { goal: 'reduce_variable_spending', categories: [{ categoryId: 'refunds', classification: 'flexible' }] },
    });
    expect(saved.statusCode).toBe(200);
    const response = await app.inject({ method: 'GET', url: '/api/v1/budget-improvements?periodMonths=3' });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.categoryBreakdown.find((item: { categoryId: string }) => item.categoryId === 'refunds')).toMatchObject({
      observedExpenseMinor: 5_000, latestMonthExpenseMinor: -15_000, priorMonthsAverageExpenseMinor: 10_000,
      budgetedMinor: 10_000, budgetSpentMinor: -15_000,
    });
    expect(response.json().data.proposals).toEqual([]);
    rows = historical.filter(row => row.date.startsWith('2026-10') && !row.id.endsWith('-refund'));
    spent = -15_000;
    const incomplete = await app.inject({ method: 'GET', url: '/api/v1/budget-improvements?periodMonths=3' });
    expect(incomplete.json().data.categoryBreakdown[0]).toMatchObject({
      latestMonthExpenseMinor: 15_000, priorMonthsAverageExpenseMinor: null, budgetSpentMinor: 15_000,
    });
    expect(incomplete.json().data.proposals).toEqual([]);
  })
});
