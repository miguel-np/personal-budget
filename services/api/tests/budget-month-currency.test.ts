import type { BudgetMonthRecord } from '@personal-budget/finance-core';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupTestApps, config, createRepository, createTestApp, temporaryDirectories, transactions } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

describe('monthly budget currency contract', () => {
  it.each([['EUR', 'GBP'], ['KWD', 'USD']] as const)(
    'labels raw %s budget amounts independently of the %s analysis preference',
    async (budgetCurrency, displayCurrency) => {
      const repository = Object.assign(createRepository(), {
        getBudgetMonth: vi.fn(async (month: string) => ({
          month, totalBudgeted: 20_000, totalSpent: -25_000, totalBalance: -5_000,
          categoryGroups: [{ id: 'spend', name: 'Gastos', is_income: false, categories: [
            { id: 'food', name: 'Alimentación', budgeted: 20_000, spent: -25_000, balance: -5_000 },
          ] }],
        })),
      });
      const app = await createTestApp(repository, { ...config, budgetCurrency });
      const preferences = await app.inject({
        method: 'PUT', url: '/api/v1/preferences/currency',
        payload: { displayCurrency, accountCurrencyOverrides: {}, exchangeRates: [] },
      });
      expect(preferences.statusCode).toBe(200);
      expect(preferences.json().data).toMatchObject({ budgetCurrency, displayCurrency });
      const result = await app.inject({ method: 'GET', url: '/api/v1/budgets/2026-10' });
      expect(result.statusCode).toBe(200);
      expect(result.json().data).toMatchObject({
        month: '2026-10', currency: budgetCurrency,
        totals: { totalBudgetedMinor: 20_000, totalSpentMinor: 25_000, totalBalanceMinor: -5_000 },
        categories: [{ categoryId: 'food', budgetedMinor: 20_000, spentMinor: 25_000, availableMinor: -5_000 }],
      });
      expect(repository.getBudgetMonth).toHaveBeenCalledWith('2026-10');
    },
  );
});

describe('monthly budget findings and alerts', () => {
  it('surfaces budget deviations only for a full completed calendar month', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'financial-intelligence-budget-window-'));
    temporaryDirectories.push(directory);
    const listTransactions = vi.fn(async (_accountId: string, startDate: string, endDate: string) =>
      transactions.filter((transaction) => transaction.date >= startDate && transaction.date <= endDate));
    const getBudgetMonth = vi.fn(async (month: string): Promise<BudgetMonthRecord> => ({
      month,
      categoryGroups: [{
        id: 'spending', name: 'Gastos', is_income: false,
        categories: [{ id: 'food', name: 'Alimentación', budgeted: 10_000, spent: -50_000 }],
      }],
    }));
    const repository = Object.assign(createRepository({ listTransactions }), { getBudgetMonth });
    const app = await createTestApp(repository, { ...config, actualDataDir: directory });
    const partial = await app.inject({
      method: 'GET', url: '/api/v1/intelligence/findings?startDate=2026-09-01&endDate=2026-09-15',
    });
    expect(partial.statusCode).toBe(200);
    expect(partial.json().data.findings.some((item: { type: string }) => item.type === 'budget-overspend')).toBe(false);
    expect(partial.json().data.warnings).toContain('Desviaciones de presupuesto no incluidas: el intervalo no cubre un mes natural completo ya cerrado.');
    expect(getBudgetMonth).not.toHaveBeenCalled();

    const complete = await app.inject({
      method: 'GET', url: '/api/v1/intelligence/findings?startDate=2026-09-01&endDate=2026-09-30',
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.json().data.findings.some((item: { type: string }) => item.type === 'budget-overspend')).toBe(true);
    expect(getBudgetMonth).toHaveBeenCalledWith('2026-09');
    const authentic = complete.json().data.findings.find((item: { type: string }) => item.type === 'budget-overspend');
    const original = await getBudgetMonth('2026-09');
    const group = original.categoryGroups[0]!;
    const row = group.categories![0]!;
    for (const spent of [50_000, 0, null]) {
      getBudgetMonth.mockResolvedValueOnce({
        ...original, categoryGroups: [{ ...group, categories: [{ ...row, spent }] }],
      });
      const evaluated = await app.inject({
        method: 'GET', url: '/api/v1/intelligence/findings?startDate=2026-09-01&endDate=2026-09-30',
      });
      expect(evaluated.json().data.findings.some((item: { type: string }) => item.type === 'budget-overspend')).toBe(false);
    }
    const recovered = await app.inject({
      method: 'GET', url: '/api/v1/intelligence/findings?startDate=2026-09-01&endDate=2026-09-30',
    });
    expect(recovered.json().data.findings.find((item: { type: string }) => item.type === 'budget-overspend').id).toBe(authentic.id);
  });

  it('evaluates budget rules once per month and supports dismissing the event', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-alerts-'));
    temporaryDirectories.push(directory);
    let hidden = false;
    const repository = Object.assign(createRepository(), {
      getBudgetMonth: vi.fn(async (month: string) => ({
        month,
        categoryGroups: [{
          id: 'spend', name: 'Gastos', is_income: false, hidden,
          categories: [{ id: 'food', name: 'Alimentación', hidden: false, budgeted: 100_000, spent: -120_000, balance: -20_000 }],
        }],
        totalBudgeted: 100_000, totalSpent: -120_000, totalBalance: -20_000,
      })),
      getBudgetAllocations: vi.fn(async () => [{ categoryId: 'food', amountMinor: 100_000 }]),
    }) as BudgetRepository;
    const app = await createTestApp(repository, { ...config, actualDataDir: directory });
    const alertMonth = '2026-10';
    const initial = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + alertMonth });
    expect(initial.statusCode).toBe(200);
    expect(initial.json().data.alerts).toEqual([]);
    expect(initial.json().data.evaluatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const saved = await app.inject({
      method: 'PUT', url: '/api/v1/budget-alerts/rules',
      payload: { rules: [
        { categoryId: 'food', metric: 'percent_used', threshold: 90, enabled: true },
        { categoryId: 'food', metric: 'overspend_percent', threshold: 10, enabled: true },
      ] },
    });
    expect(saved.statusCode).toBe(200);
    const active = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + alertMonth });
    expect(active.statusCode).toBe(200);
    expect(active.json().data.alerts).toHaveLength(2);
    expect(active.json().data.alerts.find((item: { metric: string }) => item.metric === 'percent_used')?.observedValue).toBe(120);
    expect(active.json().data.alerts.find((item: { metric: string }) => item.metric === 'overspend_percent')?.observedValue).toBe(20);

    const event = active.json().data.alerts.find((item: { metric: string }) => item.metric === 'percent_used');
    const dismissed = await app.inject({
      method: 'PATCH', url: '/api/v1/budget-alerts/events/' + event.eventId,
      payload: { ruleId: event.ruleId, categoryId: event.categoryId, month: event.month, status: 'dismissed' },
    });
    expect(dismissed.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + alertMonth });
    expect(after.statusCode).toBe(200);
    expect(after.json().data.alerts).toHaveLength(1);
    expect(after.json().data.alerts[0].metric).toBe('overspend_percent');
    hidden = true;
    const hiddenAlerts = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + alertMonth });
    expect(hiddenAlerts.json().data).toMatchObject({
      alerts: [], rules: saved.json().data,
      categories: [{ categoryId: 'food', hidden: true, budgetedMinor: 100_000, spentMinor: 120_000, availableMinor: -20_000 }],
    });
    const hiddenMonth = await app.inject({ method: 'GET', url: '/api/v1/budgets/' + alertMonth + '?includeHidden=true' });
    expect(hiddenMonth.json().data.categories).toMatchObject([{ categoryId: 'food', hidden: true, availableMinor: -20_000 }]);
    const activeOnly = await app.inject({ method: 'GET', url: '/api/v1/budgets/' + alertMonth });
    expect(activeOnly.json().data.categories).toEqual([]);
    hidden = false;
    const visibleAgain = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + alertMonth });
    expect(visibleAgain.json().data.alerts).toEqual(after.json().data.alerts);

    const invalidRule = await app.inject({
      method: 'PUT', url: '/api/v1/budget-alerts/rules',
      payload: { rules: [{ categoryId: 'food', metric: 'overspend_minor', threshold: 0, enabled: true }] },
    });
    expect(invalidRule.statusCode).toBe(400);
  });
});
