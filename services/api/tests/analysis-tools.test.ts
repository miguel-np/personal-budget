import { expect, it } from 'vitest';
import { calculateSummary } from '@personal-budget/finance-core';
import { analysisOperations, executeAnalysisPlan } from '../src/analysis-tools.js';

const today = '2026-03-01';
const summary = Object.freeze({
  ...calculateSummary([], [], { currency: 'EUR', startDate: '2026-02-01', endDate: '2026-02-28' }),
  expenseMinor: 125, incomeMinor: 200, savingsMinor: 75, transactionCount: 1,
});
const previous = { ...summary, startDate: '2026-01-01', endDate: '2026-01-31', expenseMinor: 100 };
const plan = { operations: analysisOperations };

it('projects only selected metrics and compares amounts in minor units', () => {
  expect(executeAnalysisPlan(plan, summary, previous, today).metrics).toEqual([
    { operation: 'summary', expenseMinor: 125, incomeMinor: 200, savingsMinor: 75 },
    { operation: 'spending', expenseMinor: 125 },
    { operation: 'trend', priorExpenseMinor: 100, expenseChangeMinor: 25 },
    { operation: 'reduce-spending-10', reductionMinor: 13, simulatedSavingsMinor: 88 },
  ]);
  expect(executeAnalysisPlan(plan, { ...summary, unconvertedTransactionCount: 1 }, previous, today)
    .metrics.every(item => 'unavailable' in item)).toBe(true);
  expect(() => executeAnalysisPlan(plan, summary, { ...previous, currency: 'USD' }, today)).toThrow();
  expect(() => executeAnalysisPlan(plan, summary, summary, today)).toThrow();
});

it('rejects duplicate, excessive, unknown and parameterized operations', () => {
  for (const input of [{ ...plan, accountId: 'other' }, { operations: ['summary', 'summary'] },
    { operations: ['write'] }, { operations: [...analysisOperations, 'trend'] }, { operations: [] }]) {
    expect(() => executeAnalysisPlan(input, summary, previous, today)).toThrow();
  }
});
