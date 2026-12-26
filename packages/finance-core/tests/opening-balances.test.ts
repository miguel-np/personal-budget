import { describe, expect, it } from 'vitest';
import type { BudgetCategory, BudgetTransaction } from '../src/domain.js';
import { normalizeTransactions } from '../src/ledger.js';
import { calculateSummary } from '../src/summary.js';
import { estimatePlanningCashFlow } from '../src/planning.js';
import { suggestCategories } from '../src/category-suggestions.js';
import { analyzeSmallExpenses, SmallExpenseAnalysisTooBroadError } from '../src/small-expenses.js';

const period = { startDate: '2026-01-01', endDate: '2026-01-31', currency: 'EUR' };
const categories: BudgetCategory[] = [
  { id: 'income', name: 'Salario', groupId: 'income', isIncome: true },
  { id: 'expense', name: 'Compra', groupId: 'expense', isIncome: false },
];
const row = (id: string, amount: number, category: string | null, fields: Partial<BudgetTransaction> = {}): BudgetTransaction => ({
  id, account: 'synthetic', date: '2026-01-02', currencyCode: 'EUR', amount, category, ...fields,
});
const initial = [
  row('on-positive', 100000, 'income', { starting_balance_flag: true }),
  row('on-negative', -20000, 'income', { starting_balance_flag: true }),
  row('off-positive', 15000, null, { starting_balance_flag: true }),
  row('off-negative', -5000, null, { starting_balance_flag: true, currencyCode: null }),
];
const activity = [
  row('income', 50000, 'income', { starting_balance_flag: false, payee_name: 'Starting Balance' }),
  row('expense', -10000, 'expense'),
];

describe('opening balances are stock, not period activity', () => {
  it('excludes only explicitly flagged balances, not similarly named ordinary movements', () => {
    expect(normalizeTransactions([...initial, ...activity]).map(entry => entry.id)).toEqual(['income', 'expense']);
  });
  it('does not count positive/negative starting balances as income, expenses, transfers, or missing conversions', () => {
    const summary = calculateSummary(normalizeTransactions([...initial, ...activity], { includeOpeningBalances: true }), categories, period);
    expect(summary).toMatchObject({
      incomeMinor: 50000, expenseMinor: 10000, savingsMinor: 40000, transactionCount: 2,
      excludedTransferCount: 0, excludedOpeningBalanceCount: 4, unclassifiedInflowMinor: 0,
      uncategorizedOutflowMinor: 0, unconvertedTransactionCount: 0,
    });
    expect(summary.warnings).toContain('Los saldos iniciales se excluyen de los ingresos y gastos del periodo.');
  });
  it('does not let split children of a flagged parent reappear as expenses', () => {
    const flagged = row('opening-parent', -1000, null, { starting_balance_flag: true, is_parent: true,
      subtransactions: [row('opening-child', -1000, 'expense')] });
    expect(normalizeTransactions([flagged])).toEqual([]);
    expect(normalizeTransactions([flagged], { includeOpeningBalances: true })).toMatchObject([{ id: 'opening-child', isOpeningBalance: true }]);
  });
  it('does not influence monthly planning or year-round category learning', () => {
    expect(estimatePlanningCashFlow([...initial, ...activity], categories, period)).toMatchObject({
      transactionCount: 2, monthlyIncomeMinor: 50000, monthlyExpenseMinor: 10000,
    });
    const suggestions = suggestCategories([
      row('historic', -2000, 'expense', { payee_name: 'Starting Balance' }),
      row('opening', -2000, null, { payee_name: 'Starting Balance', starting_balance_flag: true }),
    ], categories, period);
    expect(suggestions).toEqual([]);
  });
  it('keeps bounded expanded small-expense accounting and a separate opening-stock exclusion', () => {
    const opening = row('opening', -200, 'expense', { starting_balance_flag: true });
    const expense = row('purchase', -200, 'expense', { payee_name: 'Comercio' });
    const result = analyzeSmallExpenses([opening, expense], [{ id: 'synthetic', name: 'Cuenta' }], categories, period);
    expect(result.excluded.openingBalances).toBe(1);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.sourceTransactionIds).toEqual(['purchase']);
    const splitOpening = row('opening-parent', -600, 'expense', { starting_balance_flag: true, is_parent: true,
      subtransactions: [row('a', -200, 'expense'), row('b', -200, 'expense'), row('c', -200, 'expense')] });
    expect(() => analyzeSmallExpenses([splitOpening], [], categories, { ...period, maximumTransactions: 2 })).toThrow(SmallExpenseAnalysisTooBroadError);
  });

});
