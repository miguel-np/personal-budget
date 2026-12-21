import { expect, test } from 'vitest';
import { parseBudgetAllocation } from '../src/budget-allocation-amount.js';

test.each([
  ['0', 0], ['+0,00', 0], ['1,5', 150], ['1.5', 150], [' 1234.56 ', 123456],
  ['1.234,56', 123456], ['1,234.56', 123456], ['12 345', 1234500],
  ['1\u202f234\u202f567,89', 123456789], ['1\u00a0234.56', 123456],
  ['1.000.000.000.000,00', 100000000000000], ['1000000000000', 100000000000000],
] as const)('parses allocation %s in exact hundredths', (raw, expected) => {
  expect(parseBudgetAllocation(raw)).toBe(expected);
});

test.each([
  '', ' ', '-', '-1', '+', '++1', '+ 1', '1e2', '0x10', '.25', '1,', '1,234', '1.234', '1..2,00', '1,2.50',
  '1 2', '1\t234', '1\u00a0234 567,89', '1.234,567', '1,234,56', '1€2', '1 €', '$12.00',
  '0000000000000000', '1000000000000,01', '1.000.000.000.001,00', '90071992547409.92',
])('rejects invalid or ambiguous allocation %j', (raw) => {
  expect(parseBudgetAllocation(raw)).toBeNull();
});
