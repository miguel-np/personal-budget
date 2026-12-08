import { describe, expect, it } from 'vitest';
import { coveragePeriod, historyPeriod } from './setup-contracts.js';

describe('guided setup history periods', () => {
  it.each([3, 6, 12, 24, 60] as const)('uses the same inclusive month window for %i months', (months) => {
    const now = new Date('2026-12-08T12:00:00.000Z');
    expect(historyPeriod(months, '2026-12-08')).toEqual(coveragePeriod(months, now));
  });

  it('uses the current month as the final month of the selected history', () => {
    expect(historyPeriod(12, '2026-12-08')).toEqual({
      startDate: '2026-01-01',
      endDate: '2026-12-08',
    });
  });
});
