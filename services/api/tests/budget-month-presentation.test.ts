import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BudgetMonthRecord } from '@personal-budget/finance-core';
import { cleanupTestApps, createRepository, createTestApp } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

const month = '2026-10';
async function readMonth(fields: Record<string, unknown>) {
  const monthRecord = { month, categoryGroups: [], ...fields } as BudgetMonthRecord;
  const getBudgetMonth = vi.fn(async () => monthRecord);
  const setBudgetAmount = vi.fn();
  const app = await createTestApp(createRepository({ getBudgetMonth, setBudgetAmount }));
  const result = await app.inject({ method: 'GET', url: '/api/v1/budgets/' + month + '?includeHidden=true' });
  expect(result.statusCode).toBe(200);
  expect(getBudgetMonth).toHaveBeenCalledExactlyOnceWith(month);
  expect(setBudgetAmount).not.toHaveBeenCalled();
  return result.json().data;
}

describe('monthly budget mode and signed presentation', () => {
  it.each([
    { mode: 'envelope', rawAssigned: -8000, rawSpent: -10000, rawBalance: -2000, assigned: 8000, netSpent: 10000 },
    { mode: 'tracking', rawAssigned: 8000, rawSpent: -10000, rawBalance: 3000, assigned: 8000, netSpent: 10000 },
    { mode: 'envelope', rawAssigned: 8000, rawSpent: 2500, rawBalance: 3000, assigned: -8000, netSpent: -2500 },
    { mode: 'tracking', rawAssigned: -8000, rawSpent: 2500, rawBalance: null, assigned: -8000, netSpent: -2500 },
    { mode: 'envelope', rawAssigned: 0, rawSpent: 0, rawBalance: 0, assigned: 0, netSpent: 0 },
    { mode: 'unknown', rawAssigned: -8000, rawSpent: -10000, rawBalance: 0, assigned: null, netSpent: 10000 },
    { mode: undefined, rawAssigned: 8000, rawSpent: 2500, rawBalance: -1000, assigned: null, netSpent: -2500 },
  ])('preserves raw engine values and adds explicit normalized presentation %#', async entry => {
    const data = await readMonth({ budgetMode: entry.mode, totalBudgeted: entry.rawAssigned, totalSpent: entry.rawSpent, totalBalance: entry.rawBalance });
    expect(data.totals).toEqual({ totalBudgetedMinor: entry.rawAssigned, totalSpentMinor: Math.abs(entry.rawSpent), totalBalanceMinor: entry.rawBalance,
      totalIncomeMinor: null, incomeAvailableMinor: null, toBudgetMinor: null });
    expect(data.presentation).toEqual({ budgetMode: entry.mode ?? 'unknown', assignedMinor: entry.assigned, netSpentMinor: entry.netSpent });
    expect(data.month).toBe(month);
  });

  it.each([null, undefined, '5000', Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 0.1])(
    'does not invent zero or display unsafe monetary values %#', async invalid => {
      const data = await readMonth({ budgetMode: 'envelope', totalBudgeted: invalid, totalSpent: invalid, totalBalance: invalid,
        totalIncome: invalid, incomeAvailable: invalid, toBudget: invalid });
      expect(data.totals).toEqual({ totalBudgetedMinor: null, totalSpentMinor: null, totalBalanceMinor: null,
        totalIncomeMinor: null, incomeAvailableMinor: null, toBudgetMinor: null });
      expect(data.presentation).toEqual({ budgetMode: 'envelope', assignedMinor: null, netSpentMinor: null });
    });
  it('does not use sign or malformed mode metadata to infer an assignment', async () => {
    const data = await readMonth({ budgetMode: 'future-mode', totalBudgeted: -100, totalSpent: 0 });
    expect(data.presentation).toEqual({ budgetMode: 'unknown', assignedMinor: null, netSpentMinor: 0 });
  });
});
