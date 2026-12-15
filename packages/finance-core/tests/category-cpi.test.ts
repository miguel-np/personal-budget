import { describe, expect, it } from 'vitest';
import { compareCategoryCpi, meanMonthlyCpi } from '../src/category-cpi.js';

describe('compareCategoryCpi', () => {
  const valid = { previousExpenseMinor: 10_000, currentExpenseMinor: 12_000, previousIndex: 100, currentIndex: 110 };
  it('uses the relative price ratio, not percentage-point subtraction', () => {
    const value = compareCategoryCpi(valid)!;
    expect(value.nominalPercent).toBeCloseTo(20);
    expect(value.indexPercent).toBeCloseTo(10);
    expect(value.adjustedPercent).toBeCloseTo(9.090909);
  });
  it.each([
    { currentExpenseMinor: 0 }, { previousExpenseMinor: -1 }, { previousExpenseMinor: 1.5 },
    { currentIndex: null }, { previousIndex: 0 }, { currentIndex: Infinity },
  ])('abstains for missing, invalid or non-positive inputs (%j)', (override) => {
    expect(compareCategoryCpi({ ...valid, ...override })).toBeNull();
  });
});

it('averages only unique positive monthly index levels and rejects missing observations', () => {
  const values = [{ period: '2026-01', value: 100 }, { period: '2026-02', value: 107 }];
  expect(meanMonthlyCpi(['2026-01', '2026-02'], values)).toBe(103.5);
  expect(meanMonthlyCpi(['2026-01', '2026-03'], values)).toBeNull();
  expect(meanMonthlyCpi(['2026-01'], [...values, values[0]!])).toBeNull();
  expect(meanMonthlyCpi(['2026-01'], [{ period: '2026-01', value: 0 }])).toBeNull();
});
