interface SummaryCategoryTotal {
  categoryId: string | null;
  categoryName: string;
  amountMinor: number;
  transactionCount: number;
}

export interface Summary {
  currency: string;
  accountScope?: { mode: 'all' | 'selected'; accountIds: readonly string[]; accountNames: readonly string[]; label: string };
  coverage?: {
    accounts: { includedCount: number; unknownCurrencyCount: number };
    transactions: { observedCount: number; unconvertedCount: number; excludedTransferCount: number };
  };
  startDate: string;
  endDate: string;
  incomeMinor: number;
  expenseMinor: number;
  savingsMinor: number;
  savingsRatePercent: number | null;
  uncategorizedOutflowMinor: number;
  unclassifiedInflowMinor: number;
  excludedTransferCount: number;
  transactionCount: number;
  unconvertedTransactionCount: number;
  exchangeRatesUsed: readonly { fromCurrency: string; toCurrency: string; rate: string; effectiveDate: string; source: string; inverseRate: boolean; transactionCount: number }[];
  expensesByCategory: SummaryCategoryTotal[];
  incomeByCategory: SummaryCategoryTotal[];
  warnings: string[];
}
export interface SummaryRun {
  requestKey: string;
  value: Summary;
}

export function summaryValue(run: SummaryRun | null): Summary | null { return run?.value ?? null; }

export interface SummaryEmptyScope {
  mode: 'all' | 'selected';
  accounts: readonly { id: string }[];
}

export function summaryEmptyScope(run: SummaryRun | null, requestKey: string,
  period: { startDate: string; endDate: string }, selected: { mode: SummaryEmptyScope['mode']; warning?: string } | null,
  accounts: SummaryEmptyScope['accounts']): SummaryEmptyScope | null {
  if (!run || run.requestKey !== requestKey || run.value.startDate !== period.startDate ||
      run.value.endDate !== period.endDate || !selected || selected.warning) return null;
  return { mode: selected.mode, accounts };
}
