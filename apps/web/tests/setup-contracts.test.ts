import { describe, expect, it } from 'vitest';
import { setupPeriod } from '../src/setup-contracts.js';

describe('guided setup inclusive civil history', () => {
  it.each([[3, '2026-10-01'], [6, '2026-07-01'], [12, '2026-01-01'], [24, '2025-01-01'], [60, '2022-01-01']] as const)
    ('includes the current month in a %i-month window', (months, startDate) => {
      expect(setupPeriod(months, '2026-12-08')).toEqual({ startDate, endDate: '2026-12-08' });
    });

  it.each([['2027-01-01', '2026-11-01'], ['2024-02-29', '2023-12-01'], ['2025-02-28', '2024-12-01']] as const)
    ('preserves the civil end date %s across year and leap-day boundaries', (endDate, startDate) => {
      expect(setupPeriod(3, endDate)).toEqual({ startDate, endDate });
    });
});
