import { projectBrowserAnalysisEvidence } from '../src/analysis-browser-evidence.js';
import { expect, it } from 'vitest';
import { calculateSummary } from '@personal-budget/finance-core';
import { identifyAnalysisEvidence, validatedAnalysisAnswer } from '../src/analysis-answer.js';
import { analysisOperations, executeAnalysisPlan } from '../src/analysis-tools.js';

const today = '2026-03-01';
const summary = Object.freeze({
  ...calculateSummary([], [], { currency: 'EUR', startDate: '2026-02-01', endDate: '2026-02-28' }),
  expenseMinor: 125, incomeMinor: 200, savingsMinor: 75, transactionCount: 1,
});
const previous = { ...summary, startDate: '2026-01-01', endDate: '2026-01-31', expenseMinor: 100 };
const plan = { operations: analysisOperations.slice(0, 4) };

it('projects only selected metrics and compares amounts in minor units', () => {
  expect(executeAnalysisPlan(plan, summary, previous, today).metrics).toEqual([
    { operation: 'summary', expenseMinor: 125, incomeMinor: 200, savingsMinor: 75 },
    { operation: 'spending', expenseMinor: 125 },
    { operation: 'trend', currentExpenseMinor: 125, priorExpenseMinor: 100, expenseChangeMinor: 25 },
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

it('bounds category output and runs deterministic signals without passing account names', () => {
  const source = {
    accountScope: { mode: 'all' as const, label: 'private-marker', accountIds: ['a'], accountNames: ['private-marker'] },
    transactions: [{ id: 'one', account: 'a', amount: -125, date: '2026-02-02', currencyCode: 'EUR' }],
    categories: [],
  };
  const expensesByCategory = Array.from({ length: 11 }, (_, i) => ({
    categoryName: String(i), categoryId: String(i), amountMinor: 10, transactionCount: 1,
  }));
  const result = executeAnalysisPlan({ operations: analysisOperations.slice(4) },
    { ...summary, expensesByCategory }, undefined, today, source);
  expect(result.metrics).toMatchObject([
    { omitted: 1 }, { candidateCount: 0 }, { possibleFindingCount: 0 }, { monthlyNetMinor: -125 },
  ]);
  expect(JSON.stringify(result)).not.toContain('private-marker');
});


it('does not turn a partial, open or unobserved month into a monthly baseline', () => {
  const operations = { operations: ['cash-flow'] };
  const source = {
    accountScope: { mode: 'all' as const, label: '', accountIds: ['a'], accountNames: ['Ejemplo'] },
    transactions: [{ id: 'one', account: 'a', amount: -125, date: '2026-02-02', currencyCode: 'EUR' }],
    categories: [],
  };
  for (const [period, now] of [
    [{ ...summary, startDate: '2026-02-02' }, today],
    [{ ...summary, endDate: '2026-02-27' }, today],
    [summary, '2026-02-28'],
  ] as const) {
    expect(executeAnalysisPlan(operations, period, undefined, now, source).metrics)
      .toEqual([{ operation: 'cash-flow', unavailable: ['cash-flow-period'] }]);
  }
  expect(executeAnalysisPlan(operations, { ...summary, startDate: '2026-01-01' }, undefined, today, source).metrics)
    .toEqual([{ operation: 'cash-flow', unavailable: ['cash-flow-empty-months'] }]);
  const mixed = { ...source, transactions: [{ ...source.transactions[0]!, currencyCode: 'USD' }] };
  expect(executeAnalysisPlan(operations, summary, undefined, today, mixed).metrics)
    .toEqual([{ operation: 'cash-flow', unavailable: ['native-currency-required'] }]);
  const evidence = identifyAnalysisEvidence(executeAnalysisPlan(operations, summary, undefined, today, source));
  const result = validatedAnalysisAnswer(JSON.stringify({ references: [evidence.metrics[0]!.evidenceId] }), evidence);
  expect(result.answer).toMatch(/-1,25.*no una previsión/);
});

it('connects each displayed category to its own local identifier without modifying model evidence', () => {
  const withSameLabels = { ...summary, expensesByCategory: [
    { categoryId: 'first', categoryName: 'Mismo nombre', amountMinor: 125, transactionCount: 1 },
    { categoryId: 'different', categoryName: 'Mismo nombre', amountMinor: 125, transactionCount: 1 },
    { categoryId: null, categoryName: 'Sin categoría', amountMinor: 0, transactionCount: 1 },
  ] };
  const input = identifyAnalysisEvidence(executeAnalysisPlan({ operations: ['categories'] }, withSameLabels, undefined, today));
  const result = projectBrowserAnalysisEvidence(input, withSameLabels, [
    { id: 'first', name: 'Mismo nombre', groupId: 'test', isIncome: false },
  ]);
  expect(result.metrics).toMatchObject([{ categories: [
    { label: 'Mismo nombre', movementCategoryId: 'first' },
    { label: 'Mismo nombre', amountMinor: 125 },
    { label: 'Sin categoría', amountMinor: 0 },
  ] }]);
  expect(JSON.stringify(result)).not.toContain('different');
  expect(JSON.stringify(input)).not.toContain('movementCategoryId');
});


it('retains a real zero in a comparison and omits the pair when a period has no observations', () => {
  const trend = { operations: ['trend'] };
  const zero = { ...summary, expenseMinor: 0, savingsMinor: 200 };
  const ready = identifyAnalysisEvidence(executeAnalysisPlan(trend, zero, previous, today));
  expect(ready.metrics).toMatchObject([{ operation: 'trend', currentExpenseMinor: 0,
    priorExpenseMinor: 100, expenseChangeMinor: -100 }]);
  const answer = validatedAnalysisAnswer(JSON.stringify({ references: [ready.metrics[0]!.evidenceId] }), ready).answer;
  expect(answer).toMatch(/periodo analizado: 0,00\s*€.*periodo anterior: 1,00\s*€.*-1,00\s*€/u);
  const empty = { ...previous, transactionCount: 0 };
  expect(executeAnalysisPlan(trend, zero, empty, today).metrics).toEqual([{ operation: 'trend', unavailable: ['missing-comparison'] }]);
});

it('explains why the previous period is unavailable only in browser evidence', () => {
  const trend = { operations: ['trend'] };
  for (const [prior, reasons] of [
    [{ ...previous, transactionCount: 0 }, ['previous-no-observations']],
    [{ ...previous, unconvertedTransactionCount: 1, unclassifiedInflowMinor: 200 },
      ['previous-incomplete-conversions', 'previous-unclassified-inflow']],
    [undefined, ['missing-comparison']],
  ] as const) {
    const evidence = identifyAnalysisEvidence(executeAnalysisPlan(trend, summary, prior, today));
    const metric = { operation: 'trend', evidenceId: evidence.metrics[0]!.evidenceId };
    expect(projectBrowserAnalysisEvidence(evidence, summary, [], prior).metrics)
      .toEqual([{ ...metric, unavailable: reasons,
        ...(prior?.transactionCount === 0 ? { observedTrendExpense: { period: 'current', expenseMinor: 125 } } : {}),
      }]);
    expect(evidence.metrics).toEqual([{ ...metric, unavailable: ['missing-comparison'] }]);
  }
});


it('retains the single observed period for the browser without making a comparison or exposing it to the model', () => {
  const trend = { operations: ['trend'] };
  const unknown = { ...summary, transactionCount: 0 };
  const emptyPrior = { ...previous, transactionCount: 0 };
  const zero = { ...summary, expenseMinor: 0 };
  const incomplete = { ...previous, unconvertedTransactionCount: 1 };
  for (const [current, prior, expected] of [
    [unknown, previous, { period: 'previous', expenseMinor: 100 }],
    [zero, emptyPrior, { period: 'current', expenseMinor: 0 }],
    [unknown, incomplete, undefined],
    [unknown, emptyPrior, undefined],
    [summary, undefined, undefined],
  ] as const) {
    const evidence = identifyAnalysisEvidence(executeAnalysisPlan(trend, current, prior, today));
    const [browser] = projectBrowserAnalysisEvidence(evidence, current, [], prior).metrics;
    expect(browser?.unavailable).toBeDefined();
    expect(browser && 'observedTrendExpense' in browser ? browser.observedTrendExpense : undefined).toEqual(expected);
    expect(browser).not.toHaveProperty('expenseChangeMinor');
    expect(evidence.metrics[0]).not.toHaveProperty('observedTrendExpense');
    expect(validatedAnalysisAnswer(JSON.stringify({ references: [evidence.metrics[0]!.evidenceId] }), evidence).answerEvidenceIds).toEqual([]);
  }
});

it.each(['EUR', 'JPY', 'KWD'])('keeps the exact ledger hundredths in the cited answer for %s', currency => {
  const max = Number.MAX_SAFE_INTEGER;
  const evidence = identifyAnalysisEvidence(executeAnalysisPlan({ operations: ['summary'] }, {
    ...summary, currency, incomeMinor: 0, expenseMinor: max, savingsMinor: -max,
  }, undefined, today));
  const id = evidence.metrics[0]!.evidenceId;
  const result = validatedAnalysisAnswer(JSON.stringify({ references: [id] }), evidence);
  const money = new Intl.NumberFormat('es-ES', { style: 'currency', currency, maximumFractionDigits: 2 });
  expect(result.answer).toBe('Ingresos registrados: ' + money.format('0') + '. Gasto neto registrado: ' +
    money.format('90071992547409.91') + '. Ahorro neto: ' + money.format('-90071992547409.91') + '.');
  expect(result.answerEvidenceIds).toEqual([id]);
});
