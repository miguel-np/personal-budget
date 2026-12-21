import { describe, expect, it } from 'vitest';
import { urlPeriod } from '../src/finance-format.js';

describe('urlPeriod', () => {
  it('uses a valid explicit historical period', () => {
    expect(urlPeriod('?startDate=2026-07-01&endDate=2026-12-08', '2026-12-08')).toEqual({
      mode: 'custom',
      startDate: '2026-07-01',
      endDate: '2026-12-08',
    });
  });

  it('rejects invalid calendar dates and falls back to the current month', () => {
    expect(urlPeriod('?startDate=2026-02-30&endDate=2026-12-08', '2026-12-08')).toEqual({
      mode: 'month',
      startDate: '2026-12-01',
      endDate: '2026-12-08',
    });
  });

  it('rejects a reversed range and falls back to the current month', () => {
    expect(urlPeriod('?startDate=2026-12-09&endDate=2026-12-08', '2026-12-08')).toEqual({
      mode: 'month',
      startDate: '2026-12-01',
      endDate: '2026-12-08',
    });
  });
});
