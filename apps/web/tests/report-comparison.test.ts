import { describe, expect, it } from 'vitest';
import { reportComparison, reportOpenPeriodNotice } from '../src/report-comparison.js';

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
