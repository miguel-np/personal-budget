import { isIsoDate, type FinancialSummary } from '@personal-budget/finance-core';

type SummaryFields = Pick<FinancialSummary,
  'startDate' | 'endDate' | 'currency' | 'incomeMinor' | 'expenseMinor' | 'savingsMinor' |
  'transactionCount' | 'unconvertedTransactionCount' | 'excludedTransferCount' | 'unclassifiedInflowMinor'
>;

export interface SummaryPeriodEvidence {
  readonly startDate: string;
  readonly endDate: string;
  readonly temporalStatus: 'open' | 'ended';
  readonly completeness: 'not_verified';
}

type UnavailableReason = 'no-observations' | 'incomplete-conversions' | 'unclassified-inflow';

type FinancialAmounts =
  | { readonly state: 'observed'; readonly incomeMinor: number; readonly expenseMinor: number; readonly savingsMinor: number }
  | { readonly state: 'unavailable'; readonly reasons: readonly UnavailableReason[] };

export interface LocalSummaryEvidence {
  readonly schemaVersion: 1;
  readonly kind: 'observed-financial-summary';
  readonly classification: 'financial';
  readonly origin: 'finance-core';
  readonly lineage: readonly ['actual-budget', 'finance-core'];
  readonly period: SummaryPeriodEvidence;
  readonly currency: string;
  readonly unit: 'minor';
  readonly coverage: {
    readonly nonTransferCount: number;
    readonly unconvertedCount: number;
    readonly excludedTransferCount: number;
  };
  readonly amounts: FinancialAmounts;
}

function isCoherentSummary(summary: SummaryFields, period: SummaryPeriodEvidence): boolean {
  const count = [summary.transactionCount, summary.unconvertedTransactionCount, summary.excludedTransferCount];
  const amounts = [summary.incomeMinor, summary.expenseMinor, summary.savingsMinor, summary.unclassifiedInflowMinor];
  return isIsoDate(period.startDate) && isIsoDate(period.endDate) && period.startDate <= period.endDate &&
    period.startDate === summary.startDate && period.endDate === summary.endDate &&
    (period.temporalStatus === 'open' || period.temporalStatus === 'ended') && period.completeness === 'not_verified' &&
    /^[A-Z]{3}$/u.test(summary.currency) && count.every((value) => Number.isSafeInteger(value) && value >= 0) &&
    summary.unconvertedTransactionCount <= summary.transactionCount && amounts.every(Number.isSafeInteger) &&
    summary.unclassifiedInflowMinor >= 0;
}

export function summaryUnavailableReasons(summary: SummaryFields): readonly UnavailableReason[] {
  const reasons: UnavailableReason[] = [];
  if (summary.transactionCount === 0) reasons.push('no-observations');
  if (summary.unconvertedTransactionCount > 0) reasons.push('incomplete-conversions');
  if (summary.unclassifiedInflowMinor > 0) reasons.push('unclassified-inflow');
  return reasons;
}

function observedAmounts(summary: SummaryFields): FinancialAmounts {
  const reasons = summaryUnavailableReasons(summary);
  if (reasons.length > 0) return { state: 'unavailable', reasons };
  return {
    state: 'observed', incomeMinor: summary.incomeMinor, expenseMinor: summary.expenseMinor,
    savingsMinor: summary.savingsMinor,
  };
}

// A projection of an existing backend summary, never a repository or an authorization.
export function projectLocalSummaryEvidence(
  summary: SummaryFields,
  period: SummaryPeriodEvidence,
): LocalSummaryEvidence | undefined {
  if (!isCoherentSummary(summary, period)) return undefined;
  return {
    schemaVersion: 1, kind: 'observed-financial-summary', classification: 'financial',
    origin: 'finance-core', lineage: ['actual-budget', 'finance-core'],
    period: {
      startDate: period.startDate, endDate: period.endDate,
      temporalStatus: period.temporalStatus, completeness: period.completeness,
    },
    currency: summary.currency, unit: 'minor',
    coverage: {
      nonTransferCount: summary.transactionCount, unconvertedCount: summary.unconvertedTransactionCount,
      excludedTransferCount: summary.excludedTransferCount,
    },
    amounts: observedAmounts(summary),
  };
}
