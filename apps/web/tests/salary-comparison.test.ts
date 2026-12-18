import { expect, it } from 'vitest';
import { annualGross, compareGross } from '../src/salary-comparison.js';

it('compares fixed gross amounts exactly in cents across payroll schedules', () => {
  expect(compareGross('2100,01', '14', '2450.01', '12', true)).toEqual({
    currentMinor: 2940014, offerMinor: 2940012, differenceMinor: -2,
  });
  expect(compareGross('0', 'annual', '3', '14', true)?.differenceMinor).toBe(4200);
  expect(annualGross('9999999,99', '14')).toBe(13999999986);
});
it('does not equate missing, incomparable or invalid pay to zero', () => {
  for (const amount of ['', '1.000,00', '-5', '12.001', '1e5']) expect(annualGross(amount, '12')).toBeNull();
  for (const basis of ['', '13', '0']) expect(compareGross('1', basis, '2', 'annual', true)).toBeNull();
  expect(compareGross('1', 'annual', '2', 'annual', false)).toBeNull();
});
