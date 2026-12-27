import { describe, expect, it } from 'vitest';
import { budgetKnownMinor, knownBudgetObservation, verifiedBudgetObservation, verifiedBudgetRatio } from '../src/budget-net-evidence.js';

describe('explicit signed budget evidence', () => {
  it('matches exact backend rounding rather than reusing a rounded display number', () => {
    const category = { budgetedMinor: 8, netSpentMinor: 1, netPercentUsed: 12.5, state: 'budgeted' } as const;
    expect(verifiedBudgetRatio(category)).toEqual({ percent: 12.5, rounded: 13 });
    expect(verifiedBudgetObservation({ metric: 'percent_used', enabled: true, threshold: 13 }, category)).toBe(13);
    expect(verifiedBudgetRatio({ ...category, netPercentUsed: 13 })).toBeNull();
    expect(verifiedBudgetRatio({ ...category, netPercentUsed: null })).toBeNull();
    expect(verifiedBudgetRatio({ ...category, netSpentMinor: -1 })).toBeNull();
  });

  it('accepts the exact backend quotient-and-remainder ratios even when a direct floating division differs', () => {
    const low = { budgetedMinor: 22, netSpentMinor: 1, netPercentUsed: 4.545454545454545, state: 'budgeted' } as const;
    expect(verifiedBudgetRatio(low)).toEqual({ percent: 4.545454545454545, rounded: 5 });
    const high = { budgetedMinor: 131, netSpentMinor: 161, netPercentUsed: 122.90076335877862, state: 'budgeted' } as const;
    expect(verifiedBudgetRatio(high)).toEqual({ percent: 122.90076335877862, rounded: 123 });
    expect(verifiedBudgetObservation({ metric: 'percent_used', enabled: true, threshold: 123 }, high)).toBe(123);
  });

  it('requires safe signed amounts and never substitutes unavailable or malformed values', () => {
    expect(budgetKnownMinor(0)).toBe(0);
    expect(budgetKnownMinor(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
    expect(budgetKnownMinor('0')).toBeNull();
    const category = { budgetedMinor: 8_000, netSpentMinor: -10_000, netPercentUsed: null, state: 'budgeted' } as const;
    expect(verifiedBudgetObservation({ metric: 'remaining_minor', threshold: 18_000, enabled: true }, category)).toBe(18_000);
    expect(verifiedBudgetObservation({ metric: 'overspend_minor', threshold: 2_000, enabled: true }, category)).toBeNull();
    expect(verifiedBudgetObservation({ metric: 'percent_used', threshold: 80, enabled: true }, category)).toBeNull();
    expect(knownBudgetObservation({ metric: 'remaining_minor', threshold: 0, enabled: true }, { ...category, budgetedMinor: Number.MAX_SAFE_INTEGER, netSpentMinor: -1 })).toBeNull();
  });

  it('verifies a safe overrun percentage even when the larger base consumption ratio is unavailable', () => {
    const category = { budgetedMinor: 2, netSpentMinor: 180_143_985_094_820, netPercentUsed: null, state: 'budgeted' } as const;
    expect(verifiedBudgetRatio(category)).toBeNull();
    expect(verifiedBudgetObservation({ metric: 'overspend_percent', threshold: 1, enabled: true }, category)).toBe(9_007_199_254_740_900);
    expect(verifiedBudgetObservation({ metric: 'overspend_percent', threshold: 1, enabled: true }, { ...category, netPercentUsed: 125 })).toBeNull();
  });
});
