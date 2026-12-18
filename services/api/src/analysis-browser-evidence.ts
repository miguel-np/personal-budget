import type { BudgetCategory, FinancialSummary } from '@personal-budget/finance-core';
import type { identifyAnalysisEvidence } from './analysis-answer.js';
import { summaryUnavailableReasons } from './local-summary-evidence.js';
import { selectedExpenseCategories } from './analysis-insights.js';

type TrendMetric = ReturnType<typeof identifyAnalysisEvidence>['metrics'][number];

function observedTrendSide(current: FinancialSummary, prior: FinancialSummary,
  currentReasons: ReturnType<typeof summaryUnavailableReasons>, priorReasons: ReturnType<typeof summaryUnavailableReasons>) {
  if (currentReasons.length === 0 && priorReasons.length === 1 && priorReasons[0] === 'no-observations') {
    return { period: 'current' as const, expenseMinor: current.expenseMinor };
  }
  if (priorReasons.length === 0 && currentReasons.length === 1 && currentReasons[0] === 'no-observations') {
    return { period: 'previous' as const, expenseMinor: prior.expenseMinor };
  }
  return undefined;
}

function localTrendDetail(metric: TrendMetric, current: FinancialSummary, previous: FinancialSummary) {
  const priorReasons = summaryUnavailableReasons(previous);
  const currentReasons = summaryUnavailableReasons(current);
  const observed = observedTrendSide(current, previous, currentReasons, priorReasons);
  const reasons = metric.unavailable?.some(reason => reason === 'missing-comparison') && priorReasons.length
    ? priorReasons.map(reason => 'previous-' + reason) : metric.unavailable;
  return { ...metric, unavailable: reasons, ...(observed ? { observedTrendExpense: observed } : {}) };
}

/** Add local navigation and detail only after the model-facing evidence is built. */
export function projectBrowserAnalysisEvidence(
  evidence: ReturnType<typeof identifyAnalysisEvidence>,
  summary: FinancialSummary,
  categories: readonly BudgetCategory[],
  previous?: FinancialSummary,
) {
  const sources = selectedExpenseCategories(summary);
  const knownIds = new Set(categories.map(category => category.id));
  return {
    ...evidence,
    metrics: evidence.metrics.map(metric => {
      if (metric.operation === 'trend' && metric.unavailable && evidence.previousPeriod && previous?.currency === summary.currency) {
        return localTrendDetail(metric, summary, previous);
      }
      if (metric.operation !== 'categories' || !('categories' in metric) || !metric.categories) return metric;
      return {
        ...metric,
        categories: metric.categories.map((row, index) => {
          const source = sources[index];
          const id = source?.categoryId;
          if (!id || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(id) || !knownIds.has(id) ||
            source.categoryName.slice(0, 80) !== row.label || source.amountMinor !== row.amountMinor) return row;
          return { ...row, movementCategoryId: id };
        }),
      };
    }),
  };
}
