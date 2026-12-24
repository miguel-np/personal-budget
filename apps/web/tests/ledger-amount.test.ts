import { expect, it } from 'vitest';
import { ledgerAmountInput, parseAmountInput, parseLedgerAmount } from '../src/ledger-amount.js';

it('parses monetary inputs exactly at the ledger scale', () => {
  for (const [value, minor] of [
    ['0', 0], ['100', 10000], ['12,34', 1234], [' 0.1 ', 10], ['90071992547409.91', Number.MAX_SAFE_INTEGER],
  ] as const) {
    expect(parseLedgerAmount(value)).toBe(minor);
  }
  for (const value of ['', '12.345', '1.000,00', '-1', '1e2', '90071992547409.92']) {
    expect(parseLedgerAmount(value)).toBeNull();
  }
});

it('reopens stored thresholds without scaling or losing precision', () => {
  for (const [minor, value] of [[0, '0'], [10, '0.10'], [1234, '12.34'], [10000, '100'], [Number.MAX_SAFE_INTEGER, '90071992547409.91']] as const) {
    expect(ledgerAmountInput(minor)).toBe(value);
    expect(parseLedgerAmount(value)).toBe(minor);
  }
  expect(ledgerAmountInput(-1)).toBe('');
});

it('accepts signed edit drafts while rejecting ambiguous or zero amounts', () => {
  expect(parseAmountInput('-00012,5')).toBe(-1250);
  expect(parseAmountInput('+12.50')).toBe(1250);
  for (const value of ['- 2', '-1.000', '-0', '++3']) expect(parseAmountInput(value)).toBeNull();
});
