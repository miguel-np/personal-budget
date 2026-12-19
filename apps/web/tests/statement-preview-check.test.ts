import { describe, expect, it } from 'vitest';
import { statementControlCurrency, summarizePreparedRows } from '../src/statement-preview-check.js';

const date = '2026-10-12';
const rows = [
  ...Array.from({ length: 50 }, (_, index) => ({
    amount: -1, date, payee_name: 'Comercio sintético', imported_id: 'charge-' + index,
  })),
  { amount: 50, date: '2026-09-11', payee_name: 'Abono sintético', imported_id: 'credit' },
];

describe('prepared statement rows', () => {
  it('uses all prepared rows even when the last one is outside the visible sample', () => {
    expect(summarizePreparedRows(rows, 'EUR')).toEqual({
      dateRange: { start: '2026-09-11', end: date },
      totals: { charges: 50, credits: 50, net: 0, currency: 'EUR' },
    });
  });

  it('omits sums for formats without proven denomination instead of displaying zeros', () => {
    expect(statementControlCurrency(null)).toBeNull();
    for (const currencyCode of [null, 'ZZZ', 'XXX']) {
      expect(statementControlCurrency({ controlCurrencyCode: currencyCode })).toBeNull();
    }
    expect(statementControlCurrency({ controlCurrencyCode: 'EUR' })).toBe('EUR');
    expect(summarizePreparedRows(rows, null)?.totals).toBeNull();
  });

  it('does not present an empty, invalid or imprecise aggregate as a balance of zero', () => {
    expect(summarizePreparedRows([], 'EUR')).toBeNull();
    expect(summarizePreparedRows([{ date: '2026-02-29', amount: 1 }], 'EUR')).toBeNull();
    expect(summarizePreparedRows([{ date, amount: 1.5 }], 'EUR')?.totals).toBeNull();
    const limit = 2 ** 52 - 1;
    expect(summarizePreparedRows([{ date, amount: limit }], 'EUR')?.totals?.net).toBe(limit);
    for (const sign of [-1, 1]) {
      expect(summarizePreparedRows([{ date, amount: sign * limit }, { date, amount: sign }], 'EUR')).toEqual({
        dateRange: { start: date, end: date }, totals: null,
      });
    }
  });
});
