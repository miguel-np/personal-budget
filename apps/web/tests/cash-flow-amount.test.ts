import { expect, it } from 'vitest';
import { parseCashFlowAmount } from '../src/cash-flow-amount.js';

it('parses cash-flow amounts exactly at the ledger scale', () => {
  for (const [value, minor] of [
    ['0', 0], ['100', 10000], ['12,34', 1234], [' 0.1 ', 10], ['90071992547409.91', Number.MAX_SAFE_INTEGER],
  ] as const) {
    expect(parseCashFlowAmount(value)).toBe(minor);
  }
  for (const value of ['', '12.345', '1.000,00', '-1', '1e2', '90071992547409.92']) {
    expect(parseCashFlowAmount(value)).toBeNull();
  }
});
