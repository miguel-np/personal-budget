import { describe, expect, it } from 'vitest';
import type { BudgetAccount, BudgetCategory, BudgetTransaction } from '../src/domain.js';
import { analyzeSmallExpenses, SmallExpenseAnalysisTooBroadError } from '../src/small-expenses.js';
const accounts: readonly BudgetAccount[] = [
  { id: 'a', name: 'Corriente', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 0 },
  { id: 'b', name: 'USD', currencyCode: 'USD', closed: false, offBudget: false, currentBalanceMinor: 0 },
];
const categories: readonly BudgetCategory[] = [
  { id: 'food', name: 'Comida', groupId: 'spend', isIncome: false },
  { id: 'health', name: 'Salud', groupId: 'spend', isIncome: false },
  { id: 'income', name: 'Ingresos', groupId: 'income', isIncome: true },
];
const tx = (id: string, date: string, amount: number, overrides: Partial<BudgetTransaction> = {}): BudgetTransaction => ({
  id, account: 'a', date, amount, currencyCode: 'EUR', category: 'food', payee_name: 'Café Norte', ...overrides,
});
const period = { startDate: '2026-01-01', endDate: '2026-12-31' };
describe('analyzeSmallExpenses', () => {
  it('groups small charges by merchant/account/category/currency and exposes weekly/monthly/yearly trends', () => {
    const result = analyzeSmallExpenses([
      tx('1', '2026-01-05', -250), tx('2', '2026-01-12', -250), tx('3', '2026-02-02', -250),
      tx('4', '2026-01-05', -250, { account: 'b', currencyCode: 'USD' }),
      tx('5', '2026-01-05', -250, { category: 'health' }), tx('6', '2026-01-05', -900),
    ], accounts, categories, period);
    expect(result.totalSmallExpenseGroups).toBe(3);
    const group = result.groups.find((item) => item.accountId === 'a' && item.categoryId === 'food')!;
    expect(group).toMatchObject({ occurrenceCount: 3, grossAmountMinor: 750, netObservedAmountMinor: 750, currencyCode: 'EUR', thresholdMinor: 500 });
    expect(group.weeklyEvolution).toHaveLength(3);
    expect(group.monthlyEvolution).toHaveLength(2);
    expect(group.annualEvolution).toHaveLength(1);
    expect(group.sourceTransactionIds).toEqual(['1', '2', '3']);
    expect(result.excluded.aboveThreshold).toBe(1);
  });
  it('uses the minor-unit scale for each currency and does not consolidate incompatible currencies', () => {
    const result = analyzeSmallExpenses([
      tx('eur', '2026-01-05', -499), tx('usd', '2026-01-05', -499, { account: 'b', currencyCode: 'USD' }),
      tx('jpy', '2026-01-05', -5, { account: 'b', currencyCode: 'JPY' }), tx('unknown', '2026-01-05', -100, { currencyCode: null }),
      tx('no-currency-marker', '2026-01-05', -100, { currencyCode: 'XXX' }),
    ], accounts, categories, period);
    expect(result.groups.map((group) => [group.currencyCode, group.thresholdMinor])).toEqual([['EUR',500],['JPY',5],['USD',500]]);
    expect(result.excluded.unknownCurrency).toBe(2);
  });
  it('treats a sub-minor-unit threshold as zero rather than an unknown currency', () => {
    const result = analyzeSmallExpenses(
      [tx('jpy-charge', '2026-01-05', -1, { currencyCode: 'JPY', account: 'b' })],
      accounts, categories, { ...period, thresholdMajor: 0.01 },
    );
    expect(result.groups).toHaveLength(0);
    expect(result.excluded.aboveThreshold).toBe(1);
    expect(result.excluded.unknownCurrency).toBe(0);
  });
  it('keeps possible refunds separate and does not classify uncategorized or income inflows as refunds', () => {
    const result = analyzeSmallExpenses([
      tx('one', '2026-01-05', -250), tx('two', '2026-01-12', -250), tx('refund', '2026-01-20', 100),
      tx('uncategorized', '2026-01-21', 100, { category: null }), tx('income', '2026-01-22', 100, { category: 'income' }),
    ], accounts, categories, period);
    expect(result.groups[0]).toMatchObject({ occurrenceCount: 2, refundCount: 1, grossAmountMinor: 500, refundAmountMinor: 100, netObservedAmountMinor: 400 });
    expect(result.excluded.income).toBe(1);
  });
  it('flattens splits without double-counting parents and excludes transfers', () => {
    const split: BudgetTransaction = { id: 'parent', account: 'a', date: '2026-01-05', amount: -1_000, currencyCode: 'EUR', payee_name: 'Café Norte', is_parent: true,
      subtransactions: [
        { id: 'food-split', account: 'a', date: '2026-01-05', amount: -300, category: 'food' },
        { id: 'health-split', account: 'a', date: '2026-01-05', amount: -700, category: 'health' },
      ] };
    const result = analyzeSmallExpenses([split, tx('transfer', '2026-01-06', -100, { transfer_id: 'pair' })], accounts, categories, period);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ occurrenceCount: 1, grossAmountMinor: 300, categoryId: 'food' });
    expect(result.excluded.aboveThreshold).toBe(1);
    expect(result.excluded.transfers).toBe(1);
  });
  it('annualizes stable three-date recurrence candidates and labels old patterns for review', () => {
    const result = analyzeSmallExpenses([
      tx('a', '2026-01-01', -100), tx('b', '2026-02-01', -100), tx('c', '2026-03-04', -100),
    ], accounts, categories, period);
    expect(result.groups[0]!.recurrence).toMatchObject({
      occurrenceCount: 3, annualizedEstimateMinor: 1_177,
      annualizationRule: 'mean-charge-times-365-divided-by-estimated-interval-days', confidence: 'candidate_only', reviewSuggested: true,
    });
  });
  it('does not infer recurrence from two dates and documents unavailable cancellation metadata', () => {
    const result = analyzeSmallExpenses([tx('a','2026-01-01',-100),tx('b','2026-02-01',-100)], accounts, categories, period);
    expect(result.groups[0]!.recurrence).toBeNull();
    expect(result.limitations.some((item) => item.includes('marca de anulación'))).toBe(true);
  });
  it('rejects excessive scans and invalid thresholds', () => {
    expect(() => analyzeSmallExpenses([tx('1','2026-01-01',-100),tx('2','2026-01-02',-100)], accounts, categories,
      { ...period, maximumTransactions: 1 })).toThrow(SmallExpenseAnalysisTooBroadError);
    expect(() => analyzeSmallExpenses([tx('1','2026-01-01',-100)], accounts, categories,
      { ...period, thresholdMajor: 0 })).toThrow(/thresholdMajor/);
  });
});
