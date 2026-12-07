import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCsvMoney } from '../src/csv-import.js';
import {
  accountCurrency, accountNativeCurrency, localToday, sendImport, sendTransfer, stableHash, parseMoney,
} from '../src/movement-api.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('parseMoney', () => {
  it.each([
    ['1.15', 115], ['0.29', 29], ['1,15', 115], ['8.2', 820], ['19.99', 1_999], ['-0,01', -1],
    ['1.234,56', 123_456], ['1,234.56', 123_456], ['(12,50)', -1_250], ['€ 5', 500], ['+7', 700], ['  -3 ', -300],
  ])('converts %s to %i minor units without float drift', (raw, minor) => {
    expect(parseMoney(raw)).toBe(minor);
  });

  it.each([
    '', '  ', '0', '0,00', '-0.00', '1.234', '1,234', '1.2345', '1e3', '--1', '1,2,3', 'abc', '12 EUR', '()',
    '1000000000000.01',
  ])('rejects %j', (raw) => {
    expect(parseMoney(raw)).toBeNull();
  });

  it('accepts the exact upper bound and rejects values past it', () => {
    expect(parseMoney('1000000000000')).toBe(100_000_000_000_000);
    expect(parseMoney('-1000000000000')).toBe(-100_000_000_000_000);
  });

  it('agrees with the CSV parser on unambiguous inputs', () => {
    for (const raw of ['12,34', '-0,05', '1.234,56', '(9,99)']) {
      expect(parseMoney(raw)).toBe(parseCsvMoney(raw, ',')); 
    }
  });
});

describe('stableHash', () => {
  it('is deterministic and sensitive to sign and order', () => {
    expect(stableHash('1|2026-10-01|-500|Café')).toBe(stableHash('1|2026-10-01|-500|Café'));
    expect(stableHash('1|2026-10-01|-500|Café')).not.toBe(stableHash('1|2026-10-01|500|Café'));
    expect(stableHash('ab')).not.toBe(stableHash('ba'));
  });
});

describe('localToday', () => {
  it('uses the local calendar date, padded, across month and year boundaries', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 0, 1, 0, 0, 30));
    expect(localToday()).toBe('2027-01-01');
    vi.setSystemTime(new Date(2028, 1, 29, 23, 59, 59));
    expect(localToday()).toBe('2028-02-29');
    vi.setSystemTime(new Date(2026, 2, 5, 12));
    expect(localToday()).toBe('2026-03-05');
  });
});

describe('account currency helpers', () => {
  it('normalizes case and whitespace and falls back between fields', () => {
    expect(accountCurrency(undefined)).toBe('');
    expect(accountCurrency({ currencyCode: ' eur ' } as never)).toBe('EUR');
    expect(accountCurrency({ nativeCurrencyCode: 'gbp' } as never)).toBe('GBP');
    expect(accountNativeCurrency({ currencyCode: 'usd', nativeCurrencyCode: 'gbp' } as never)).toBe('GBP');
    expect(accountNativeCurrency({ currencyCode: 'usd' } as never)).toBe('USD');
  });
});

describe('sendImport / sendTransfer', () => {
  const stubFetch = (response: Partial<Response> & { json: () => Promise<unknown> }) => {
    const fetchMock = vi.fn(async () => response as Response);
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('posts JSON and returns the data payload, merging source options', async () => {
    const fetchMock = stubFetch({ ok: true, json: async () => ({ data: { added: 1, updated: 0, errors: 0 } }) });
    const result = await sendImport('/api/v1/import/preview', 'a1', [], { sourceFormat: 'ofx', allowUnverifiedCurrency: false });
    expect(result).toEqual({ added: 1, updated: 0, errors: 0 });
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toEqual({ accountId: 'a1', records: [], sourceFormat: 'ofx', allowUnverifiedCurrency: false });
  });

  it('surfaces the API message, a default message, or a missing-data error', async () => {
    stubFetch({ ok: false, json: async () => ({ error: { message: 'Rechazado' } }) });
    await expect(sendImport('/api/v1/import/commit', 'a1', [])).rejects.toThrow('Rechazado');
    stubFetch({ ok: false, json: async () => { throw new Error('not json'); } });
    await expect(sendImport('/api/v1/import/commit', 'a1', [])).rejects.toThrow('La API local rechazó la importación.');
    stubFetch({ ok: true, json: async () => ({}) });
    await expect(sendImport('/api/v1/import/commit', 'a1', [])).rejects.toThrow('resultado verificable');
    stubFetch({ ok: false, json: async () => ({}) });
    await expect(sendTransfer('/api/v1/transfers/commit', {} as never)).rejects.toThrow('rechazó la transferencia');
    stubFetch({ ok: true, json: async () => ({}) });
    await expect(sendTransfer('/api/v1/transfers/preview', {} as never)).rejects.toThrow('previsualización verificable');
  });
});
