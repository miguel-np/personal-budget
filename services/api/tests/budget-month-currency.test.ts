import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupTestApps, config, createRepository, createTestApp } from './app-test-fixtures.js';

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
