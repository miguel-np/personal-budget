import { describe, expect, it } from 'vitest';
import { compareSpending, observedSpendingDates, spendingMovementsLink, spendingPeriods, type SpendingSummary } from '../src/assistant-spending.js';

const summary: SpendingSummary = {
  startDate: '2026-04-01', endDate: '2026-04-30',
  currency: 'EUR', expenseMinor: 12000, transactionCount: 6, unconvertedTransactionCount: 0,
  expensesByCategory: [
    { categoryId: 'utilities', categoryName: 'Suministros', amountMinor: 8000 },
    { categoryId: 'market', categoryName: 'Supermercado', amountMinor: 4000 },
  ],
  accountScope: { accountIds: ['one', 'two'], label: 'Cuentas elegidas' },
};

describe('periods in the guided comparison', () => {
  it('uses the same observed days in both months and clips to the shorter one', () => {
    expect(spendingPeriods('2027-03', '2027-03-30')).toEqual({
      current: { startDate: '2027-03-01', endDate: '2027-03-28' },
      previous: { startDate: '2027-02-01', endDate: '2027-02-28' },
    });
    expect(spendingPeriods('2028-03', '2028-03-30')?.current.endDate).toBe('2028-03-29');
  });

  it('compares complete closed calendar months across year boundaries', () => {
    expect(spendingPeriods('2027-01', '2027-03-30')).toEqual({
      current: { startDate: '2027-01-01', endDate: '2027-01-31' },
      previous: { startDate: '2026-12-01', endDate: '2026-12-31' },
    });
  });

  it('rejects invalid and future months', () => {
    for (const month of ['', '2027-3', '2027-00', '2027-04', '1000-01']) {
      expect(spendingPeriods(month, '2027-03-30')).toBeNull();
    }
  });
});

describe('evidence in the guided comparison', () => {
  it('ranks changes by size and retains a category absent in the chosen month', () => {
    const previous: SpendingSummary = {
      ...summary, expenseMinor: 7000,
      accountScope: { accountIds: ['two', 'one'], label: 'Cuentas elegidas' },
      expensesByCategory: [
        { categoryId: 'old', categoryName: 'Otro gasto', amountMinor: 5000 },
        { categoryId: 'market', categoryName: 'Supermercado', amountMinor: 2000 },
      ],
    };
    expect(compareSpending(summary, previous)).toMatchObject({
      state: 'ready', deltaMinor: 5000,
      changes: [
        { categoryId: 'utilities', amountMinor: 8000, previousMinor: 0, deltaMinor: 8000 },
        { categoryId: 'old', amountMinor: 0, previousMinor: 5000, deltaMinor: -5000 },
        { categoryId: 'market', amountMinor: 4000, previousMinor: 2000, deltaMinor: 2000 },
      ],
    });
  });

  it('abstains when transfers or missing transactions could be mistaken for zero, or context differs', () => {
    const overrides = [{ transactionCount: 0 }, { currency: 'USD' }, { unconvertedTransactionCount: 1 },
      { accountScope: { accountIds: ['other', 'two'], label: 'Cuentas elegidas' } }];
    for (const override of overrides) {
      expect(compareSpending(summary, { ...summary, ...override })).toMatchObject({ state: 'unavailable' });
    }
  });

  it('keeps verified zero separate from missing data and constructs a historical audit link', () => {
    const noSpending = { ...summary, expenseMinor: 0, expensesByCategory: [] };
    expect(compareSpending(noSpending, noSpending)).toEqual({ state: 'ready', changes: [], deltaMinor: 0 });
    expect(spendingMovementsLink(summary)).toBe('/movements?startDate=2026-04-01&endDate=2026-04-30');
  });
});

it('accepts observed dates only when both civil dates are ordered and within the period', () => {
  const withDates = (first: unknown, last: unknown): SpendingSummary => ({
    ...summary, coverage: { transactions: { oldestObservedDate: first, newestObservedDate: last } },
  });
  expect(observedSpendingDates(withDates('2026-04-04', '2026-04-04'))).toEqual({ first: '2026-04-04', last: '2026-04-04' });
  for (const [first, last] of [
    [null, '2026-04-04'], ['2026-04-00', '2026-04-04'], ['2026-04-05', '2026-04-04'],
    ['2026-03-31', '2026-04-04'], ['2026-04-04', '2026-05-01'], ['2026-04-04', '2026-04-31'],
  ]) {
    expect(observedSpendingDates(withDates(first, last))).toBeNull();
  }
});

it('rejects duplicate accounts and categories and incomplete or imprecise figures', () => {
  for (const change of [
    { accountScope: { label: 'Duplicadas', accountIds: ['one', 'one'] } },
    { unconvertedTransactionCount: NaN }, { transactionCount: -1 }, { expenseMinor: Number.MAX_SAFE_INTEGER + 1 },
    { expensesByCategory: [summary.expensesByCategory[0]!, summary.expensesByCategory[0]!] },
  ]) expect(compareSpending({ ...summary, ...change }, summary).state).toBe('unavailable');
});
