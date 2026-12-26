import { calculateSummary, normalizeCurrencyCode, normalizeTransactions } from '@personal-budget/finance-core';
import type { BudgetAccount, BudgetCategory, BudgetTransaction } from '@personal-budget/finance-core';
import type { resolveAccountScope } from './account-scope.js';
import type { CurrencyPreferences } from './currency-preferences.js';

// Only a bounded offset is accepted. Existing clients without an offset keep UTC.
export function summaryCivilDate(now: Date, offsetHeader: unknown): string {
  const offset = typeof offsetHeader === 'string' && /^-?\d{1,3}$/u.test(offsetHeader) ? Number(offsetHeader) : 0;
  const minutes = offset >= -720 && offset <= 840 ? offset : 0;
  return new Date(now.getTime() + minutes * 60_000).toISOString().slice(0, 10);
}

interface ScopedSummaryReportInput {
  readonly period: { readonly startDate: string; readonly endDate: string };
  readonly accounts: readonly BudgetAccount[];
  readonly categories: readonly BudgetCategory[];
  readonly scope: ReturnType<typeof resolveAccountScope>;
  readonly transactions: readonly BudgetTransaction[];
  readonly preferences: CurrencyPreferences;
  readonly today: string;
}

function coverageLeafTransactions(transactions: readonly BudgetTransaction[]): readonly BudgetTransaction[] {
  const leaves: BudgetTransaction[] = [];
  for (const transaction of transactions) {
    if (transaction.is_child === true || transaction.parent_id) continue;
    if (transaction.subtransactions && transaction.subtransactions.length > 0) {
      leaves.push(...transaction.subtransactions.map(child => transaction.starting_balance_flag === true
        ? { ...child, starting_balance_flag: true } : child));
    } else {
      leaves.push(transaction);
    }
  }
  return leaves;
}

function accountCoverage({ accounts, scope, preferences }: ScopedSummaryReportInput) {
  const scopedAccountIds = new Set(scope.accounts.map((account) => account.id));
  const openCount = accounts.filter((account) => !account.closed).length;
  const includedAccounts = accounts.filter((account) => scopedAccountIds.has(account.id));
  return {
    totalCount: accounts.length,
    openCount,
    closedCount: accounts.length - openCount,
    includedCount: includedAccounts.length,
    excludedOpenCount: openCount - includedAccounts.length,
    unknownCurrencyCount: includedAccounts.filter((account) =>
      !normalizeCurrencyCode(account.currencyCode) &&
      !normalizeCurrencyCode(preferences.accountCurrencyOverrides[account.id]),
    ).length,
  };
}

function transactionCoverage({ transactions, accounts, categories, preferences }: ScopedSummaryReportInput) {
  const observed = coverageLeafTransactions(transactions);
  const activity = observed.filter(transaction => transaction.starting_balance_flag !== true);
  const dates = observed.map((transaction) => transaction.date).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date));
  const knownCategoryIds = new Set(categories.map((category) => category.id));
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const knownCurrency = (transaction: BudgetTransaction) => Boolean(
    normalizeCurrencyCode(transaction.currencyCode) ??
    normalizeCurrencyCode(transaction.currency_code) ??
    normalizeCurrencyCode(preferences.accountCurrencyOverrides[transaction.account]) ??
    normalizeCurrencyCode(accountsById.get(transaction.account)?.currencyCode),
  );
  return {
    observedCount: observed.length,
    oldestObservedDate: dates.length ? dates.reduce((earliest, date) => date < earliest ? date : earliest) : null,
    newestObservedDate: dates.length ? dates.reduce((latest, date) => date > latest ? date : latest) : null,
    uncategorizedCount: activity.filter((transaction) =>
      !transaction.transfer_id && (!transaction.category || !knownCategoryIds.has(transaction.category)),
    ).length,
    unknownCurrencyCount: activity.filter((transaction) => !knownCurrency(transaction)).length,
  };
}

/** Formats data already read within the caller's effective scope; does not authorize or read it. */
export function buildScopedSummaryReport(input: ScopedSummaryReportInput) {
  const { period, scope, transactions, categories, preferences, today } = input;
  const summary = calculateSummary(normalizeTransactions(transactions, { includeOpeningBalances: true }), categories, {
    startDate: period.startDate, endDate: period.endDate,
    currency: preferences.displayCurrency, exchangeRates: preferences.exchangeRates,
  });
  return {
    ...summary,
    accountScope: scope.metadata,
    coverage: {
      period: {
        startDate: period.startDate,
        endDate: period.endDate,
        temporalStatus: period.endDate >= today ? 'open' as const : 'ended' as const,
        completeness: 'not_verified' as const,
      },
      accounts: accountCoverage(input),
      transactions: {
        ...transactionCoverage(input),
        unconvertedCount: summary.unconvertedTransactionCount,
        excludedTransferCount: summary.excludedTransferCount,
        ...(summary.excludedOpeningBalanceCount ? { excludedOpeningBalanceCount: summary.excludedOpeningBalanceCount } : {}),
      },
      importHistoryStatus: 'not_recorded' as const,
    },
  };
}

/** One account scope, conversion table and ledger read for all twelve months. */
export function yearlyTotals(year: number, transactions: readonly BudgetTransaction[],
  categories: readonly BudgetCategory[], preferences: CurrencyPreferences) {
  const buckets = Array.from({ length: 12 }, (): BudgetTransaction[] => []);
  for (const row of transactions) {
    if (!row.date.startsWith(year + '-')) continue;
    buckets[Number(row.date.slice(5, 7)) - 1]?.push(row);
  }
  return buckets.map((rows, index) => {
    const startDate = year + '-' + String(index + 1).padStart(2, '0') + '-01';
    const endDate = new Date(Date.UTC(year, index + 1, 0)).toISOString().slice(0, 10);
    const summary = calculateSummary(normalizeTransactions(rows, { includeOpeningBalances: true }), categories, {
      startDate, endDate, currency: preferences.displayCurrency, exchangeRates: preferences.exchangeRates,
    });
    const { currency, incomeMinor, expenseMinor, savingsMinor, transactionCount, unconvertedTransactionCount } = summary;
    return { startDate, endDate, currency, incomeMinor, expenseMinor, savingsMinor, transactionCount,
      unconvertedTransactionCount, warningCount: summary.warnings.length };
  });
}
