import { additionalMetric, type AnalysisSource } from './analysis-insights.js';
import { z } from 'zod';
import type { FinancialSummary } from '@personal-budget/finance-core';
import { projectLocalFinancialToolResult } from './local-financial-tool-catalog.js';

export const analysisOperations = ['summary', 'spending', 'trend', 'reduce-spending-10', 'categories', 'recurring', 'alerts', 'cash-flow'] as const;
export type AnalysisOperation = typeof analysisOperations[number];
export const planSchema = z.strictObject({
  operations: z.array(z.enum(analysisOperations)).min(1).max(4)
    .refine(items => new Set(items).size === items.length),
});

function project(summary: FinancialSummary, today: string) {
  const { startDate, endDate } = summary;
  const result = projectLocalFinancialToolResult({ id: 'financial.summary.observed', version: 1 }, {
    ...summary, coverage: { period: {
      startDate, endDate, temporalStatus: endDate < today ? 'ended' : 'open', completeness: 'not_verified',
    } },
  });
  if (result.status !== 'ok') throw new RangeError('Invalid financial evidence');
  return result.evidence;
}

function safe(value: number) {
  if (!Number.isSafeInteger(value)) throw new RangeError('Invalid financial amount');
  return value;
}

/** Backend snapshots only. No account, period, expression or amount is supplied by the model. */
export function executeAnalysisPlan(
  input: unknown, summary: FinancialSummary, previous: FinancialSummary | undefined, today: string, source?: AnalysisSource,
) {
  const { operations } = planSchema.parse(input);
  const current = project(summary, today);
  const prior = previous && operations.includes('trend') ? project(previous, today) : undefined;
  if (prior && (prior.currency !== current.currency || prior.period.endDate >= current.period.startDate)) {
    throw new RangeError('Incompatible comparison');
  }
  const metrics = operations.map(operation => {
    const amounts = current.amounts;
    if (amounts.state !== 'observed') return { operation, unavailable: amounts.reasons };
    switch (operation) {
      case 'categories':
      case 'recurring':
      case 'alerts':
      case 'cash-flow': return additionalMetric(operation, summary, source, today);
      case 'summary': return { operation, incomeMinor: amounts.incomeMinor, savingsMinor: amounts.savingsMinor,
        expenseMinor: amounts.expenseMinor };
      case 'spending': return { operation, expenseMinor: amounts.expenseMinor };
      case 'trend': return prior?.amounts.state === 'observed'
        ? { operation, currentExpenseMinor: amounts.expenseMinor, priorExpenseMinor: prior.amounts.expenseMinor,
          expenseChangeMinor: safe(amounts.expenseMinor - prior.amounts.expenseMinor) }
        : { operation, unavailable: ['missing-comparison'] };
      case 'reduce-spending-10': {
        const reductionMinor = Math.round(Math.max(0, amounts.expenseMinor) / 10);
        return { operation, reductionMinor, simulatedSavingsMinor: safe(amounts.savingsMinor + reductionMinor) };
      }
    }
  });
  const { period, coverage, currency, classification, lineage, unit } = current;
  return { period, coverage, currency, classification, lineage, unit, metrics,
    ...(prior ? { previousPeriod: prior.period, previousCoverage: prior.coverage } : {}) };
}
