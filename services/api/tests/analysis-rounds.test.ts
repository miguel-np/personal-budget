import { expect, it, vi } from 'vitest';
import { calculateSummary } from '@personal-budget/finance-core';
import { collectEvidence } from '../src/analysis-rounds.js';
import { analysisOperations } from '../src/analysis-tools.js';

const summary = { ...calculateSummary([], [], { currency: 'EUR', startDate: '2026-02-01', endDate: '2026-02-28' }),
  expenseMinor: 125, incomeMinor: 200, savingsMinor: 75, transactionCount: 1 };
const current = { summary, source: { transactions: [], categories: [],
  accountScope: { mode: 'all' as const, label: '', accountIds: ['a'], accountNames: ['private-marker'] } } };

it('extends the plan twice, preserves evidence ids and reads comparison once', async () => {
  const read = vi.fn(async () => ({ ...summary, startDate: '2026-01-01', endDate: '2026-01-31' }));
  const turn = vi.fn(async (_: string, text: string) => {
    expect(text).not.toContain('private-marker');
    const metrics = JSON.parse(text).metrics;
    if (metrics.length === 1) return '{"operations":["trend"]}';
    if (metrics.length === 2) return '{"operations":["summary"]}';
    return JSON.stringify({ references: [metrics[0].evidenceId] });
  });
  const result = await collectEvidence({ operations: ['spending'] }, current, read, turn, 4, analysisOperations);
  expect(read).toHaveBeenCalledOnce();
  expect(result.evidence.metrics).toHaveLength(3);
  expect(result.validation).toMatchObject({ rounds: 4, answerEvidenceIds: [JSON.parse(turn.mock.calls[0]![1]).metrics[0].evidenceId] });
});

it.each([[2, 'trend'], [4, 'spending']] as const)('stops at the turn cap or repeated operation', async (limit, operation) => {
  const read = vi.fn();
  const turn = vi.fn(async () => JSON.stringify({ operations: [operation] }));
  const result = await collectEvidence({ operations: ['spending'] }, current, read, turn, limit, analysisOperations);
  expect(result.validation).toMatchObject({ partial: true, rounds: 2 });
  expect(read).not.toHaveBeenCalled();
  expect(turn).toHaveBeenCalledOnce();
});
