import { describe, expect, it } from 'vitest';
import { budgetNetPercent, roundedBudgetNetPercent, evaluateBudgetAlertRules, type BudgetAlertCategory } from '../src/budget-alerts.js';
const categories = [
  { categoryId: 'food', categoryName: 'Alimentación', budgetedMinor: 20_000, spentMinor: 18_000, netSpentMinor: 18_000, availableMinor: 2_000, state: 'budgeted' as const },
  { categoryId: 'zero', categoryName: 'Cero', budgetedMinor: 0, spentMinor: 3_000, netSpentMinor: 3_000, availableMinor: -3_000, state: 'zero' as const },
  { categoryId: 'none', categoryName: 'Sin asignar', budgetedMinor: null, spentMinor: 5_000, netSpentMinor: 5_000, availableMinor: null, state: 'unbudgeted' as const },
  { categoryId: 'unknown', categoryName: 'Desconocido', budgetedMinor: null, spentMinor: null, netSpentMinor: null, availableMinor: null, state: 'unknown' as const },
  { categoryId: 'hidden', categoryName: 'Oculta', budgetedMinor: 1_000, spentMinor: 1_500, netSpentMinor: 1_500, availableMinor: -500, state: 'budgeted' as const, hidden: true },
];
describe('budget alert evaluation', () => {
  it('evaluates consumption and remaining thresholds without dividing by zero', () => {
    const alerts = evaluateBudgetAlertRules([
      { id: 'r1', categoryId: 'food', metric: 'percent_used', threshold: 90, enabled: true },
      { id: 'r2', categoryId: 'zero', metric: 'percent_used', threshold: 1, enabled: true },
      { id: 'r3', categoryId: 'food', metric: 'remaining_minor', threshold: 2_000, enabled: true },
    ], categories, '2026-11');
    expect(alerts).toHaveLength(2);
    expect(alerts.map((alert) => alert.observedValue)).toEqual([90, 2_000]);
  });
  it('detects relative overspend only when the assigned budget is positive', () => {
    const alerts = evaluateBudgetAlertRules([
      { id: 'relative', categoryId: 'food', metric: 'overspend_percent', threshold: 10, enabled: true },
      { id: 'zero', categoryId: 'zero', metric: 'overspend_percent', threshold: 1, enabled: true },
    ], categories, '2026-11');
    expect(alerts).toHaveLength(0);
    const overBudget = [{ ...categories[0]!, spentMinor: 24_000, netSpentMinor: 24_000 }];
    const crossed = evaluateBudgetAlertRules([{ id: 'relative', categoryId: 'food', metric: 'overspend_percent', threshold: 10, enabled: true }], overBudget, '2026-11');
    expect(crossed[0]).toMatchObject({ observedValue: 20, metric: 'overspend_percent' });
  });
  it('supports explicit zero allocations for overspend but skips missing/hidden budgets', () => {
    const alerts = evaluateBudgetAlertRules([
      { id: 'zero', categoryId: 'zero', metric: 'overspend_minor', threshold: 1_000, enabled: true },
      { id: 'none', categoryId: 'none', metric: 'overspend_minor', threshold: 1, enabled: true },
      { id: 'hidden', categoryId: 'hidden', metric: 'overspend_minor', threshold: 1, enabled: true },
    ], categories, '2026-11');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.observedValue).toBe(3_000);
  });
  it('does not evaluate disabled rules and rejects invalid thresholds or months', () => {
    expect(evaluateBudgetAlertRules([{ id: 'x', categoryId: 'food', metric: 'percent_used', threshold: 100, enabled: false }], categories, '2026-11')).toEqual([]);
    expect(() => evaluateBudgetAlertRules([{ id: 'x', categoryId: 'food', metric: 'percent_used', threshold: -1, enabled: true }], categories, '2026-11')).toThrow(/threshold/);
    expect(() => evaluateBudgetAlertRules([{ id: 'high', categoryId: 'food', metric: 'percent_used', threshold: 501, enabled: true }], categories, '2026-11')).toThrow(/between 1 and 500/);
    expect(() => evaluateBudgetAlertRules([{ id: 'high-relative', categoryId: 'food', metric: 'overspend_percent', threshold: 501, enabled: true }], categories, '2026-11')).toThrow(/between 1 and 500/);
    expect(() => evaluateBudgetAlertRules([{ id: 'zero', categoryId: 'food', metric: 'overspend_minor', threshold: 0, enabled: true }], categories, '2026-11')).toThrow(/greater than zero/);
    expect(() => evaluateBudgetAlertRules([], categories, '2026-13')).toThrow(/YYYY-MM/);
  });
});

describe('signed monthly category rules', () => {
  const subject = { categoryId: 'target', categoryName: 'Sintética', budgetedMinor: 8000, spentMinor: 10000, netSpentMinor: -10000, availableMinor: -500, state: 'budgeted' as const };
  const metrics = [
    { id: 'pct', metric: 'percent_used' as const, threshold: 80 },
    { id: 'relative', metric: 'overspend_percent' as const, threshold: 10 },
    { id: 'absolute', metric: 'overspend_minor' as const, threshold: 1000 },
    { id: 'remaining', metric: 'remaining_minor' as const, threshold: 0 },
  ].map(rule => ({ ...rule, categoryId: subject.categoryId, enabled: true }));
  it('does not interpret a net refund or previous negative balance as current overspending', () => {
    expect(evaluateBudgetAlertRules(metrics, [subject], '2026-11')).toEqual([]);
    const remaining = { ...metrics[3]!, threshold: 18000 };
    expect(evaluateBudgetAlertRules([remaining], [subject], '2026-11')[0]).toMatchObject({
      observedValue: 18000, message: expect.stringContaining('asignación del mes'),
    });
  });
  it('keeps real mixed spending, consumption, and remaining independent of carryover', () => {
    const mixed = { ...subject, spentMinor: 9500, netSpentMinor: 9500, availableMinor: 3000 };
    expect(evaluateBudgetAlertRules(metrics, [mixed], '2026-11').map(alert => [alert.metric, alert.observedValue])).toEqual([
      ['overspend_minor', 1500], ['percent_used', 119], ['overspend_percent', 19], ['remaining_minor', -1500],
    ]);
  });
  it('allows explicit zero absolute rules, never divides by zero or treats a withdrawal as an assignment', () => {
    const zero = { ...subject, budgetedMinor: 0, spentMinor: 3000, netSpentMinor: 3000, state: 'zero' as const };
    expect(evaluateBudgetAlertRules(metrics, [zero], '2026-11').map(alert => alert.metric)).toEqual(['overspend_minor', 'remaining_minor']);
    expect(evaluateBudgetAlertRules(metrics, [{ ...zero, budgetedMinor: -8000, state: 'budgeted' }], '2026-11')).toEqual([]);
  });
  it.each([undefined, null, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 0.1])('fails closed without safe signed evidence %#', netSpentMinor => {
    expect(evaluateBudgetAlertRules(metrics, [{ ...subject, netSpentMinor } as BudgetAlertCategory], '2026-11')).toEqual([]);
  });
  it('uses the same exact signed-ratio basis for the UI and integer threshold observation', () => {
    expect(budgetNetPercent(8000, 9500)).toBe(118.75);
    expect(roundedBudgetNetPercent(8000, 9500)).toBe(119);
    expect(roundedBudgetNetPercent(200, 1)).toBe(1);
    expect(budgetNetPercent(8000, 0)).toBe(0);
    expect(roundedBudgetNetPercent(8000, -10000)).toBeNull();
    expect(budgetNetPercent(1, Number.MAX_SAFE_INTEGER)).toBeNull();
    expect(roundedBudgetNetPercent(100, Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    expect(budgetNetPercent(100, Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  });
  it('never emits an unsafe integer amount or percentage', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const refund = { ...subject, budgetedMinor: max, netSpentMinor: -max };
    expect(evaluateBudgetAlertRules([{ ...metrics[3]!, threshold: max }], [refund], '2026-11')).toEqual([]);
    const large = { ...subject, budgetedMinor: 1, netSpentMinor: max };
    expect(evaluateBudgetAlertRules(metrics, [large], '2026-11').map(alert => [alert.metric, alert.observedValue])).toEqual([
      ['overspend_minor', max - 1], ['remaining_minor', 1 - max],
    ]);
  });
});
