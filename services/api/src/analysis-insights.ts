import {
  buildFinancialAnomalyFindings, detectRecurringCandidates, estimatePlanningCashFlow, normalizeTransactions,
  type BudgetCategory, type BudgetTransaction, type FinancialSummary,
} from '@personal-budget/finance-core';
import type { AccountScopeMetadata } from './account-scope.js';

export interface AnalysisSource {
  transactions: readonly BudgetTransaction[];
  categories: readonly BudgetCategory[];
  accountScope: AccountScopeMetadata;
}

export function selectedExpenseCategories(summary: Pick<FinancialSummary, 'expensesByCategory'>) {
  return summary.expensesByCategory.slice(0, 10);
}

export function additionalMetric(
  operation: 'categories' | 'recurring' | 'alerts' | 'cash-flow',
  summary: FinancialSummary, source: AnalysisSource | undefined, today: string,
) {
  const { startDate, endDate, currency } = summary;
  if (operation === 'categories') {
    const categories = selectedExpenseCategories(summary).map(item => ({
      label: item.categoryName.slice(0, 80), amountMinor: item.amountMinor,
    }));
    return { operation, categories, omitted: summary.expensesByCategory.length - categories.length };
  }
  if (!source) return { operation, unavailable: ['missing-source'] };
  const { transactions, categories, accountScope } = source;
  const period = { startDate, endDate };
  if (operation === 'recurring') {
    return { operation, candidateCount: detectRecurringCandidates(transactions, period).length };
  }
  const entries = normalizeTransactions(transactions);
  if (entries.some(entry => !entry.isTransfer && entry.currencyCode !== currency)) {
    return { operation, unavailable: ['native-currency-required'] };
  }
  if (operation === 'alerts') {
    const result = buildFinancialAnomalyFindings(entries, {
      period, currency, categories, accountScope, calculatedAt: new Date().toISOString(),
      historyStartDate: startDate, enabledKinds: ['possible-duplicate', 'repeated-small-charges'],
    });
    return { operation, possibleFindingCount: result.findings.length };
  }
  const lastDay = new Date(endDate + 'T00:00:00Z');
  lastDay.setUTCDate(lastDay.getUTCDate() + 1);
  if (!startDate.endsWith('-01') || lastDay.getUTCDate() !== 1 || endDate >= today) {
    return { operation, unavailable: ['cash-flow-period'] };
  }
  const estimate = estimatePlanningCashFlow(transactions, categories, { currency, ...period });
  if (estimate.emptyMonths > 0) return { operation, unavailable: ['cash-flow-empty-months'] };
  const monthlyNetMinor = estimate.monthlySavingsMinor;
  if (!Number.isSafeInteger(monthlyNetMinor)) throw new RangeError('Invalid estimate');
  return { operation, monthlyNetMinor, warnings: estimate.warnings };
}
