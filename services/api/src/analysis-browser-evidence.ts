import type { BudgetCategory, FinancialSummary } from '@personal-budget/finance-core';
import type { identifyAnalysisEvidence } from './analysis-answer.js';
import { summaryUnavailableReasons } from './local-summary-evidence.js';
import { selectedExpenseCategories } from './analysis-insights.js';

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
      if (metric.operation === 'trend' && previous && metric.unavailable?.some(reason => reason === 'missing-comparison')) {
        const reasons = summaryUnavailableReasons(previous);
        if (reasons.length) return { ...metric, unavailable: reasons.map(reason => 'previous-' + reason) };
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
