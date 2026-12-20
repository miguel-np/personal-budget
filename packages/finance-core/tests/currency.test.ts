import { describe, expect, it } from 'vitest';
import { convertAmountMinor, convertNativeValuationToHundredths } from '../src/currency.js';
import type { ExchangeRate } from '../src/currency.js';

const rates: readonly ExchangeRate[] = [
  { fromCurrency: 'USD', toCurrency: 'EUR', rate: '0.9', effectiveDate: '2026-10-01', source: 'manual' },
  { fromCurrency: 'USD', toCurrency: 'EUR', rate: '0.92', effectiveDate: '2026-10-20', source: 'manual correction' },
];

describe('currency conversion', () => {
  it('keeps the same-currency amount unchanged without requiring an exchange rate', () => {
    expect(convertAmountMinor(123456, 'EUR', 'EUR', '2026-10-25', [])).toMatchObject({
      amountMinor: 123456, fromCurrency: 'EUR', toCurrency: 'EUR', rate: '1', source: 'identity',
    });
  });

  it('chooses the most recent rate effective on the transaction civil date', () => {
    expect(convertAmountMinor(10000, 'USD', 'EUR', '2026-10-25', rates)).toMatchObject({
      amountMinor: 9200, rate: '0.92', effectiveDate: '2026-10-20', source: 'manual correction',
    });
    expect(convertAmountMinor(10000, 'USD', 'EUR', '2026-10-10', rates).amountMinor).toBe(9000);
  });

  it('supports inverse rates and preserves negative expense signs', () => {
    expect(convertAmountMinor(-10000, 'EUR', 'USD', '2026-10-25', rates)).toMatchObject({
      amountMinor: -10870, inverseRate: true, rate: '0.92', effectiveDate: '2026-10-20',
    });
  });

  it('does not invent a rate or assume a currency for unknown source data', () => {
    expect(convertAmountMinor(1234, null, 'EUR', '2026-10-25', rates)).toMatchObject({
      amountMinor: null, fromCurrency: null, warning: expect.stringMatching(/desconocida/i),
    });
    expect(convertAmountMinor(1234, 'GBP', 'EUR', '2026-10-25', rates)).toMatchObject({
      amountMinor: null, warning: expect.stringMatching(/Falta un tipo de cambio/i),
    });
  });

  it('rejects unsafe amounts, malformed dates, and invalid targets', () => {
    expect(() => convertAmountMinor(Number.MAX_SAFE_INTEGER + 1, 'EUR', 'EUR', '2026-10-25', [])).toThrow(/safe integer/i);
    expect(() => convertAmountMinor(100, 'EUR', 'eur', '2026-10-25', [])).not.toThrow();
    expect(() => convertAmountMinor(100, 'EUR', 'bad!', '2026-10-25', [])).toThrow(/Target currency/i);
    expect(() => convertAmountMinor(100, 'EUR', 'USD', 'not-a-date', rates)).toThrow(/Conversion date/i);
  });
});

describe('native valuation conversion to ledger hundredths', () => {
  const date = '2026-10-25';
  const rate = (fromCurrency: string, toCurrency: string, value: string, effectiveDate = date) =>
    ({ fromCurrency, toCurrency, rate: value, effectiveDate, source: 'manual' });

  it.each([
    [1250, 'JPY', 125000],
    [12345, 'KWD', 1235],
    [-12345, 'KWD', -1235],
    [123456, 'CLF', 1235],
    [123456, 'UYW', 1235],
    [1234, 'EUR', 1234],
    [0, 'JPY', 0],
  ] as const)('uses the native scale in %s %s without needing a rate', (amount, currency, expected) => {
    expect(convertNativeValuationToHundredths(amount, currency, currency, date, [])).toBe(expected);
    expect(convertAmountMinor(amount, currency, currency, date, [])).toMatchObject({
      amountMinor: amount, rate: '1', effectiveDate: date, source: 'identity', inverseRate: false,
    });
  });

  it('selects the most recent eligible rate and rounds only after scaling and conversion', () => {
    const dated = [rate('JPY', 'EUR', '0.005', '2026-10-04'), rate('JPY', 'EUR', '0.006', '2026-10-20'),
      rate('JPY', 'EUR', '0.007', '2026-10-26')];
    expect(convertNativeValuationToHundredths(1250, 'JPY', 'EUR', date, dated)).toBe(750);
    expect(convertAmountMinor(1250, 'JPY', 'EUR', date, dated)).toMatchObject({ amountMinor: 8, rate: '0.006' });
    expect(convertNativeValuationToHundredths(12345, 'KWD', 'EUR', date, [rate('KWD', 'EUR', '3')])).toBe(3704);
    expect(convertNativeValuationToHundredths(1, 'KWD', 'EUR', date, [rate('KWD', 'EUR', '5')])).toBe(1);
    expect(convertNativeValuationToHundredths(-1, 'KWD', 'EUR', date, [rate('KWD', 'EUR', '5')])).toBe(-1);
    expect(convertNativeValuationToHundredths(1234, 'EUR', 'JPY', date, [rate('JPY', 'EUR', '0.005')])).toBe(246800);
    expect(convertNativeValuationToHundredths(1234, 'EUR', 'KWD', date, [rate('KWD', 'EUR', '4')])).toBe(309);
  });

  it('returns unavailable instead of assuming precision, a rate or a representable output', () => {
    expect(convertNativeValuationToHundredths(100, 'ZZZ', 'EUR', date, [rate('ZZZ', 'EUR', '1')])).toBeNull();
    expect(convertNativeValuationToHundredths(100, 'EUR', 'ZZZ', date, [rate('EUR', 'ZZZ', '1')])).toBeNull();
    expect(convertNativeValuationToHundredths(100, 'JPY', 'EUR', date, [rate('JPY', 'EUR', '1', '2026-10-26')])).toBeNull();
    expect(convertNativeValuationToHundredths(Number.MAX_SAFE_INTEGER, 'JPY', 'JPY', date, [])).toBeNull();
    expect(convertNativeValuationToHundredths(Number.MAX_SAFE_INTEGER, 'EUR', 'KWD', date, [rate('EUR', 'KWD', '3')])).toBeNull();
    expect(convertNativeValuationToHundredths(Number.MAX_SAFE_INTEGER, 'EUR', 'EUR', date, [])).toBe(Number.MAX_SAFE_INTEGER);
    expect(convertNativeValuationToHundredths(1.5, 'JPY', 'JPY', date, [])).toBeNull();
  });
});
