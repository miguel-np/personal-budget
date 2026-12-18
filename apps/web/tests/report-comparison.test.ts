import { describe, expect, it } from 'vitest';
import { canCompareReportMetric, reportComparison, reportOpenPeriodNotice } from '../src/report-comparison.js';

const complete = { currency: 'EUR', transactionCount: 3, unconvertedTransactionCount: 0 };

describe('report comparison coverage', () => {
  it('distinguishes currency equality from adequate coverage', () => {
    expect(reportComparison(complete, { ...complete, transactionCount: 0 })).toMatchObject({
      sameCurrency: true, reason: 'no-activity',
    });
    expect(reportComparison({ ...complete, unconvertedTransactionCount: 1 }, complete)).toMatchObject({
      sameCurrency: true, reason: 'missing-conversions', currentNote: expect.stringContaining('Importes parciales'),
    });
    expect(reportComparison(complete, { ...complete, currency: 'GBP' })).toMatchObject({
      sameCurrency: false, reason: 'different-currencies',
    });
  });

  it('compares effective account sets rather than labels or ordering', () => {
    const current = { ...complete, accountScope: { accountIds: ['a', 'b'], label: 'Ámbito actual' } };
    const reordered = { ...current, accountScope: { accountIds: ['b', 'a'], label: 'Otro rótulo' } };
    expect(reportComparison(current, reordered).reason).toBeNull();
    const previous = { ...current, accountScope: { accountIds: ['a', 'c'], label: 'Ámbito actual' } };
    const mismatch = reportComparison(current, previous);
    expect(mismatch).toMatchObject({ sameCurrency: true, reason: 'different-accounts' });
    expect(canCompareReportMetric(mismatch, true)).toBe(false);
    expect(canCompareReportMetric(mismatch, false)).toBe(false);
    expect(reportComparison(previous, current).reason).toBe('different-accounts');
    expect(reportComparison(current, { ...previous, currency: 'GBP' })).toMatchObject({
      sameCurrency: false, reason: 'different-accounts',
    });
    expect(reportComparison(current, complete).reason).toBeNull();
    expect(canCompareReportMetric(reportComparison(current, { ...current, currency: 'GBP' }), true)).toBe(true);
  });

  it('does not interpret missing or invalid coverage as complete', () => {
    expect(reportComparison({ currency: 'EUR', transactionCount: 2 }, complete).reason).toBe('unknown');
    expect(reportComparison(complete, { ...complete, unconvertedTransactionCount: 4 }).reason).toBe('unknown');
  });

  it('allows comparisons with confirmed activity independently of monetary amounts', () => {
    expect(reportComparison(complete, { ...complete, currency: ' eur ' })).toEqual({
      sameCurrency: true, reason: null, notice: null, currentNote: null, previousNote: null,
    });
  });
});

it('marks only intervals ending after the local calendar day', () => {
  const today = '2026-12-14';
  expect(reportOpenPeriodNotice(today, '2026-11-30', today)).toBeNull();
  expect(reportOpenPeriodNotice('2026-12-31', today, today)).toContain('El periodo actual termina después de hoy');
  expect(reportOpenPeriodNotice(today, '2026-12-15', today)).toContain('El periodo anterior termina después de hoy');
  expect(reportOpenPeriodNotice('2026-12-31', '2026-12-15', today)).toContain('Ambos periodos terminan después de hoy');
});
