import { describe, expect, it } from 'vitest';
import { assessNetWorth, comparePeriodValues, getBudgetAlerts, budgetSignalEvaluable, type BudgetSignalCategory } from '../src/financial-signals.js';

function budgetCategory(overrides: Partial<BudgetSignalCategory> = {}): BudgetSignalCategory {
  return {
    categoryId: 'food',
    categoryName: 'Alimentación',
    isIncome: false,
    isExpenseConfirmed: true,
    hidden: false,
    budgetedMinor: 10_000,
    spentMinor: 8_500,
    netSpentMinor: 8_500, netPercentUsed: 85, state: 'budgeted',
    availableMinor: 1_500,
    percentUsed: 85,
    ...overrides,
  };
}

describe('financial dashboard signals', () => {
  it('calculates absolute comparison and only gives percentage for a positive baseline', () => {
    expect(comparePeriodValues(12_000, 10_000)).toEqual({ absoluteMinor: 2_000, percentageChange: 20 });
    expect(comparePeriodValues(7_000, 0)).toEqual({ absoluteMinor: 7_000, percentageChange: null });
    expect(comparePeriodValues(100, -50)).toEqual({ absoluteMinor: 150, percentageChange: null });
    expect(() => comparePeriodValues(Number.MAX_SAFE_INTEGER, -1)).toThrow(RangeError);
  });

  it('ranks overspent categories above near-limit categories and uses known budget values only', () => {
    const alerts = getBudgetAlerts([
      budgetCategory({ categoryId: 'near', categoryName: 'Cerca del límite', percentUsed: 85 }),
      budgetCategory({ categoryId: 'over-small', categoryName: 'Exceso pequeño', availableMinor: -500, percentUsed: 105, netSpentMinor: 10_500, netPercentUsed: 105 }),
      budgetCategory({ categoryId: 'over-large', categoryName: 'Exceso grande', availableMinor: -2_000, percentUsed: 120, netSpentMinor: 12_000, netPercentUsed: 120 }),
      budgetCategory({ categoryId: 'unknown', budgetedMinor: null, percentUsed: null, netPercentUsed: null, state: 'unknown' }),
      budgetCategory({ categoryId: 'unknown-spend', spentMinor: null, netSpentMinor: null, netPercentUsed: null, availableMinor: null }),
      budgetCategory({ categoryId: 'unbudgeted', budgetedMinor: 0, percentUsed: null, netPercentUsed: null, state: 'unbudgeted' }),
      budgetCategory({ categoryId: 'income', isIncome: true }),
      budgetCategory({ categoryId: 'hidden', hidden: true }),
      budgetCategory({ categoryId: 'under-limit', percentUsed: 50, netSpentMinor: 5_000, netPercentUsed: 50 }),
    ]);
    expect(alerts.map((alert) => alert.categoryId)).toEqual(['over-large', 'over-small', 'near']);
    expect(alerts[0]?.kind).toBe('over-budget');
    expect(alerts[0]?.overByMinor).toBe(2_000);
  });

  it('never promotes refunds or legacy ratios into a spending signal, but keeps negative category balances', () => {
    const refund = budgetCategory({ spentMinor: 12_500, percentUsed: 125, netSpentMinor: -12_500, netPercentUsed: null, availableMinor: 22_500 });
    expect(getBudgetAlerts([refund])).toEqual([]);
    expect(budgetSignalEvaluable(refund)).toBe(true);
    const negative = { ...refund, availableMinor: -500 };
    expect(getBudgetAlerts([negative])[0]).toMatchObject({ kind: 'over-budget', availableMinor: -500, overByMinor: 500, netSpentMinor: -12_500, percentUsed: null });
    const legacy = budgetCategory({ netSpentMinor: null, netPercentUsed: null });
    expect(getBudgetAlerts([legacy])).toEqual([]);
    expect(budgetSignalEvaluable(legacy)).toBe(false);
    expect(getBudgetAlerts([{ ...legacy, availableMinor: -200 }])[0]).toMatchObject({ availableMinor: -200, netSpentMinor: null, percentUsed: null });
    expect(getBudgetAlerts([budgetCategory({ netSpentMinor: 1_000, netPercentUsed: 125 })])).toEqual([]);
  });

  it('requires explicit expense classification before showing a negative category balance', () => {
    const untyped = { ...budgetCategory({ netSpentMinor: null, netPercentUsed: null, availableMinor: -500 }), isExpenseConfirmed: false };
    const { isExpenseConfirmed, ...legacy } = untyped;
    expect(isExpenseConfirmed).toBe(false);
    const confirmed = { ...untyped, isExpenseConfirmed: true };
    expect(getBudgetAlerts([untyped, legacy])).toEqual([]);
    expect(budgetSignalEvaluable(untyped)).toBe(false);
    expect(budgetSignalEvaluable(legacy)).toBe(false);
    expect(getBudgetAlerts([confirmed])[0]).toMatchObject({ kind: 'over-budget', availableMinor: -500, netSpentMinor: null, percentUsed: null });
    expect(budgetSignalEvaluable(confirmed)).toBe(true);
  });

  it('does not claim a default limit was evaluable with absent, zero or negative assignment', () => {
    for (const [budgetedMinor, state] of [[0, 'unbudgeted'], [0, 'zero'], [-500, 'budgeted'], [null, 'unknown']] as const) {
      const row = budgetCategory({ budgetedMinor, state, netSpentMinor: 100, netPercentUsed: null, availableMinor: 1_000 });
      expect(getBudgetAlerts([row])).toEqual([]);
      expect(budgetSignalEvaluable(row)).toBe(false);
      expect(budgetSignalEvaluable({ ...row, netSpentMinor: -100 })).toBe(false);
      expect(getBudgetAlerts([{ ...row, availableMinor: -200 }])[0]).toMatchObject({ availableMinor: -200, percentUsed: null });
    }
  });

  it('does not turn unknown spend into zero and supports a configurable threshold', () => {
    expect(getBudgetAlerts([budgetCategory({ spentMinor: null, netSpentMinor: null, netPercentUsed: null, availableMinor: null })])).toEqual([]);
    expect(getBudgetAlerts([budgetCategory({ percentUsed: 79, netSpentMinor: 7_900, netPercentUsed: 79 })])).toEqual([]);
    expect(getBudgetAlerts([budgetCategory({ percentUsed: 80, netSpentMinor: 8_000, netPercentUsed: 80 })])[0]?.kind).toBe('near-limit');
    expect(() => getBudgetAlerts([], 0)).toThrow(RangeError);
  });
});

describe('net worth eligibility', () => {
  it('does not infer a liability from a negative balance when classification is missing', () => {
    const result = assessNetWorth([
      { id: 'negative', closed: false, offBudget: false, displayBalanceMinor: -50_000, displayCurrency: 'EUR' },
    ], 'EUR');
    expect(result.status).toBe('unavailable');
    expect(result.amountMinor).toBeNull();
    expect(result.reasons.join(' ')).toContain('no permiten deducirla');
  });

  it('requires every selected balance to be converted to the reporting currency', () => {
    const result = assessNetWorth([
      { id: 'cash', closed: false, offBudget: false, classification: 'asset', displayBalanceMinor: 100_000, displayCurrency: 'EUR' },
      { id: 'foreign', closed: false, offBudget: false, classification: 'asset', displayBalanceMinor: null, displayCurrency: 'EUR' },
    ], 'EUR');
    expect(result.status).toBe('incomplete');
    expect(result.amountMinor).toBeNull();
  });

  it('uses explicit classifications and makes off-budget inclusion auditable', () => {
    const accounts = [
      { id: 'cash', closed: false, offBudget: false, classification: 'asset' as const, displayBalanceMinor: 100_000, displayCurrency: 'EUR' },
      { id: 'loan', closed: false, offBudget: true, classification: 'liability' as const, displayBalanceMinor: -30_000, displayCurrency: 'EUR' },
      { id: 'closed', closed: true, offBudget: false, classification: 'asset' as const, displayBalanceMinor: 5_000, displayCurrency: 'EUR' },
    ];
    const included = assessNetWorth(accounts, 'EUR');
    expect(included.status).toBe('available');
    expect(included.amountMinor).toBe(70_000);
    expect(included.includedAccountIds).toEqual(['cash', 'loan']);
    expect(included.excludedAccountIds).toEqual(['closed']);

    const excluded = assessNetWorth(accounts, 'EUR', undefined, false);
    expect(excluded.amountMinor).toBe(100_000);
    expect(excluded.includedAccountIds).toEqual(['cash']);
    expect(excluded.excludedAccountIds).toEqual(['loan', 'closed']);
    expect(excluded.reasons.join(' ')).toContain('fuera de presupuesto están excluidas');
  });
  it('treats an explicitly known zero balance as zero rather than unknown', () => {
    const result = assessNetWorth([
      { id: 'zero-cash', closed: false, offBudget: false, classification: 'asset', displayBalanceMinor: 0, displayCurrency: 'EUR' },
    ], 'EUR');
    expect(result.status).toBe('available');
    expect(result.amountMinor).toBe(0);
    expect(result.includedAccountIds).toEqual(['zero-cash']);
  });

});
