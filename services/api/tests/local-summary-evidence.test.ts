import { calculateSummary, type BudgetCategory, type LedgerEntry } from '@personal-budget/finance-core';
import { describe, expect, it } from 'vitest';
import { projectLocalSummaryEvidence } from '../src/local-summary-evidence.js';

const period = { startDate: '2026-02-01', endDate: '2026-02-28', temporalStatus: 'ended', completeness: 'not_verified' } as const;
const income: BudgetCategory = { id: 'private-income-id', name: 'Private synthetic income name', groupId: 'income', isIncome: true };
const expense: BudgetCategory = { id: 'private-expense-id', name: 'Private synthetic expense name', groupId: 'expense', isIncome: false };
const options = { startDate: period.startDate, endDate: period.endDate, currency: 'EUR' };

function entry(id: string, amountMinor: number, patch: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    id, accountId: 'synthetic-private-account', date: '2026-02-11', amountMinor, currencyCode: 'EUR',
    categoryId: expense.id, transferId: null, isTransfer: false, ...patch,
  };
}

describe('projectLocalSummaryEvidence', () => {
  it('uses the exact deterministic totals and exposes only minimum evidence', () => {
    const calculated = calculateSummary([
      entry('synthetic-income', 12_000, { categoryId: income.id }),
      entry('synthetic-spend', -5_000), entry('synthetic-refund', 1_000),
      entry('synthetic-transfer', 900, { isTransfer: true }),
      entry('outside-period', -20_000, { date: '2026-03-01' }),
    ], [income, expense], options);

    const result = projectLocalSummaryEvidence(calculated, { ...period, temporalStatus: 'open' });
    expect(result).toEqual({
      schemaVersion: 1, kind: 'observed-financial-summary', classification: 'financial',
      origin: 'finance-core', lineage: ['actual-budget', 'finance-core'],
      period: { ...period, temporalStatus: 'open' }, currency: 'EUR', unit: 'minor',
      coverage: { nonTransferCount: 3, unconvertedCount: 0, excludedTransferCount: 1 },
      amounts: {
        state: 'observed', incomeMinor: calculated.incomeMinor, expenseMinor: calculated.expenseMinor, savingsMinor: calculated.savingsMinor,
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/synthetic-private-account|Private synthetic expense name|private-expense-id|exchangeRatesUsed/u);
  });

  it('distinguishes no observations, including transfer-only periods, from observed zero', () => {
    const transferOnly = calculateSummary([entry('transfer', 2_000, { isTransfer: true })], [expense], options);
    const zero = calculateSummary([entry('spend', -2_000), entry('refund', 2_000)], [expense], options);

    expect(projectLocalSummaryEvidence(transferOnly, period)).toMatchObject({
      coverage: { nonTransferCount: 0, excludedTransferCount: 1 },
      amounts: { state: 'unavailable', reasons: ['no-observations'] },
    });
    expect(projectLocalSummaryEvidence(zero, period)?.amounts)
      .toEqual({ state: 'observed', incomeMinor: 0, expenseMinor: 0, savingsMinor: 0 });
  });

  it('keeps coverage but withholds amounts when conversion or classification is incomplete', () => {
    const partial = calculateSummary([
      entry('eur', -2_000), entry('unconverted', -1_000, { currencyCode: 'GBP' }),
      entry('unclassified', 3_000, { categoryId: null }),
    ], [expense], options);

    expect(projectLocalSummaryEvidence(partial, period)).toMatchObject({
      coverage: { nonTransferCount: 3, unconvertedCount: 1 },
      amounts: { state: 'unavailable', reasons: ['incomplete-conversions', 'unclassified-inflow'] },
    });
    expect(projectLocalSummaryEvidence(partial, period)?.amounts).not.toHaveProperty('expenseMinor');
  });

  it('exposes an already converted total without copying private rate sources', () => {
    const converted = calculateSummary([entry('converted', -1_000, { currencyCode: 'GBP' })], [expense], {
      ...options, exchangeRates: [
        { fromCurrency: 'GBP', toCurrency: 'EUR', rate: '1.2', effectiveDate: period.startDate, source: 'Private synthetic rate label' },
      ],
    });
    const result = projectLocalSummaryEvidence(converted, period);
    expect(result?.amounts).toEqual({ state: 'observed', incomeMinor: 0, expenseMinor: 1_200, savingsMinor: -1_200 });
    expect(result?.coverage.unconvertedCount).toBe(0);
    expect(JSON.stringify(result)).not.toContain('Private synthetic rate label');
  });

  it('rejects inconsistent periods or impossible count and amount metadata', () => {
    const summary = calculateSummary([], [], options);
    expect(projectLocalSummaryEvidence(summary, { ...period, endDate: '2026-02-27' })).toBeUndefined();
    expect(projectLocalSummaryEvidence({ ...summary, currency: '' }, period)).toBeUndefined();
    expect(projectLocalSummaryEvidence({ ...summary, unconvertedTransactionCount: 1 }, period)).toBeUndefined();
    expect(projectLocalSummaryEvidence({ ...summary, savingsMinor: Number.NaN }, period)).toBeUndefined();
  });
});
