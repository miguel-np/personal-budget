import { describe, expect, it } from 'vitest';
import {
  compareDebtRepaymentStrategies,
  simulateDebtRepayment,
  type DebtAmortizationDebt,
  type DebtRepaymentInput,
} from '../src/debt-amortization.js';

const debts: readonly DebtAmortizationDebt[] = [
  { id: 'small', name: 'Saldo pequeño', currency: 'EUR', balanceMinor: 10_000, annualAprBps: 1_200, minimumPaymentMinor: 1_000 },
  { id: 'large', name: 'Saldo grande', currency: 'EUR', balanceMinor: 30_000, annualAprBps: 2_400, minimumPaymentMinor: 1_000 },
];

function input(overrides: Partial<DebtRepaymentInput> = {}): DebtRepaymentInput {
  return {
    debts, currency: 'EUR', startMonth: '2026-12', monthlyExtraMinor: 500,
    horizonMonths: 120, ...overrides,
  };
}

describe('deterministic debt repayment planner', () => {
  it('returns byte-for-byte equivalent values for identical inputs', () => {
    expect(compareDebtRepaymentStrategies(input())).toEqual(compareDebtRepaymentStrategies(input()));
  });

  it('uses the smallest opening balance first for snowball and the highest APR first for avalanche', () => {
    const comparison = compareDebtRepaymentStrategies(input());
    expect(comparison.snowball.priorityOrder[0]).toBe('small');
    expect(comparison.avalanche.priorityOrder[0]).toBe('large');
    expect(comparison.snowball.monthlySchedule[0]?.additionalPaymentsMinor).toBeGreaterThan(0);
    expect(comparison.avalanche.monthlySchedule[0]?.additionalPaymentsMinor).toBeGreaterThan(0);
  });

  it('requires an explicitly selected first debt for the hybrid strategy', () => {
    const comparison = compareDebtRepaymentStrategies(input());
    expect(comparison.hybrid).toBeNull();
    expect(comparison.warnings).toContain('La estrategia híbrida requiere elegir expresamente una deuda inicial.');
    const hybrid = simulateDebtRepayment(input(), 'hybrid', 'large');
    expect(hybrid.strategy).toBe('hybrid');
    expect(hybrid.priorityOrder[0]).toBe('large');
    expect(hybrid.monthlySchedule[0]?.additionalPaymentsMinor).toBeGreaterThan(0);
  });

  it('does not combine different currencies', () => {
    expect(() => compareDebtRepaymentStrategies(input({
      debts: [...debts, { ...debts[0]!, id: 'usd', currency: 'USD' }],
    }))).toThrow(/selected currency/i);
  });

  it('applies all minimum payments before distributing the remaining fixed budget', () => {
    const result = simulateDebtRepayment(input({ monthlyExtraMinor: 0, horizonMonths: 1 }), 'snowball');
    expect(result.monthlySchedule[0]).toMatchObject({
      minimumPaymentsMinor: 2_000,
      additionalPaymentsMinor: 0,
      totalPaidMinor: 2_000,
    });
  });

  it('rolls minimum-payment capacity from an already paid debt to the next priority', () => {
    const result = simulateDebtRepayment(input({
      debts: [
        { ...debts[0]!, balanceMinor: 100, minimumPaymentMinor: 500 },
        { ...debts[1]!, balanceMinor: 10_000, minimumPaymentMinor: 500 },
      ],
      monthlyExtraMinor: 0,
      horizonMonths: 1,
    }), 'snowball');
    expect(result.status).toBe('horizon_exceeded');
    expect(result.monthlySchedule[0]?.totalPaidMinor).toBe(1_000);
    expect(result.monthlySchedule[0]?.closingBalanceMinor).toBeLessThan(10_000);
  });

  it('clamps a final partial payment to the remaining balance and estimates month end', () => {
    const result = simulateDebtRepayment(input({
      debts: [{ ...debts[0]!, balanceMinor: 100, annualAprBps: 0, minimumPaymentMinor: 1_000 }],
      monthlyExtraMinor: 0,
      horizonMonths: 2,
    }), 'snowball');
    expect(result.status).toBe('paid_off');
    expect(result.totalPaidMinor).toBe(100);
    expect(result.estimatedPayoffDate).toBe('2026-12-31');
  });

  it('supports zero balances without producing negative payments', () => {
    const result = simulateDebtRepayment(input({
      debts: [{ ...debts[0]!, balanceMinor: 0 }],
      monthlyExtraMinor: 0,
    }), 'avalanche');
    expect(result.status).toBe('paid_off');
    expect(result.monthsSimulated).toBe(0);
    expect(result.monthlyMinimumBudgetMinor).toBe(0);
    expect(result.monthlyPaymentBudgetMinor).toBe(0);
    expect(result.totalPaidMinor).toBe(0);
  });

  it('does not count the minimum of an already-zero balance as a monthly obligation', () => {
    const result = simulateDebtRepayment(input({
      debts: [
        { ...debts[0]!, balanceMinor: 0, minimumPaymentMinor: 500 },
        { ...debts[1]!, balanceMinor: 10_000, minimumPaymentMinor: 100 },
      ],
      monthlyExtraMinor: 0,
      horizonMonths: 1,
    }), 'avalanche');
    expect(result.monthlyMinimumBudgetMinor).toBe(100);
    expect(result.monthlySchedule[0]?.minimumPaymentsMinor).toBe(100);
    expect(result.totalPaidMinor).toBe(100);
  });

  it('uses half-up rounding for monthly interest', () => {
    const result = simulateDebtRepayment(input({
      debts: [{ ...debts[0]!, balanceMinor: 5_000, annualAprBps: 120, minimumPaymentMinor: 100 }],
      monthlyExtraMinor: 0,
      horizonMonths: 1,
    }), 'avalanche');
    expect(result.monthlySchedule[0]?.interestAccruedMinor).toBe(5);
  });

  it('warns when minimum payments do not cover monthly interest', () => {
    const result = simulateDebtRepayment(input({
      debts: [{ ...debts[0]!, balanceMinor: 10_000, annualAprBps: 100_000, minimumPaymentMinor: 1 }],
      monthlyExtraMinor: 0,
      horizonMonths: 2,
    }), 'avalanche');
    expect(result.warnings.some((warning) => warning.includes('no cubre el interés'))).toBe(true);
    expect(result.status).toBe('non_convergent');
  });

  it('detects an exhausted horizon and invalid numeric bounds', () => {
    const result = simulateDebtRepayment(input({ monthlyExtraMinor: 0, horizonMonths: 1 }), 'snowball');
    expect(result.status).toBe('horizon_exceeded');
    expect(() => simulateDebtRepayment(input({ monthlyExtraMinor: -1 }), 'snowball')).toThrow(/monthlyExtraMinor/);
    expect(() => simulateDebtRepayment(input({ horizonMonths: 601 }), 'snowball')).toThrow(/horizonMonths/);
    expect(() => simulateDebtRepayment(input({
      debts: [{ ...debts[0]!, balanceMinor: Number.MAX_SAFE_INTEGER, annualAprBps: 100_000 }],
    }), 'snowball')).toThrow(/debt balance including interest/i);
  });

  it('applies scheduled APR changes from their effective month before monthly interest accrues', () => {
    const result = simulateDebtRepayment(input({
      debts: [{
        ...debts[0]!,
        balanceMinor: 120_000,
        minimumPaymentMinor: 0,
        annualAprBps: 1_200,
        rateChanges: [{ effectiveMonth: '2027-02', annualAprBps: 2_400 }],
      }],
      startMonth: '2027-01',
      monthlyExtraMinor: 0,
      horizonMonths: 2,
    }), 'avalanche');

    expect(result.monthlySchedule.map((row) => row.interestAccruedMinor)).toEqual([1_200, 2_424]);
    expect(result.monthlySchedule.map((row) => row.appliedAprByDebt[0]?.annualAprBps)).toEqual([1_200, 2_400]);
    expect(result.debts[0]?.rateChanges).toEqual([{ effectiveMonth: '2027-02', annualAprBps: 2_400 }]);
  });

  it('uses the last rate change effective on or before the simulation start for strategy ordering', () => {
    const result = simulateDebtRepayment(input({
      debts: [
        {
          ...debts[0]!, id: 'rate-reset', balanceMinor: 20_000, annualAprBps: 1_200,
          rateChanges: [
            { effectiveMonth: '2027-01', annualAprBps: 3_600 },
            { effectiveMonth: '2027-02', annualAprBps: 4_800 },
          ],
        },
        { ...debts[1]!, id: 'fixed', balanceMinor: 20_000, annualAprBps: 2_400 },
      ],
      startMonth: '2027-02',
      monthlyExtraMinor: 0,
      horizonMonths: 1,
    }), 'avalanche');

    expect(result.priorityOrder[0]).toBe('rate-reset');
    expect(result.monthlySchedule[0]?.appliedAprByDebt).toEqual([
      { debtId: 'fixed', debtName: 'Saldo grande', annualAprBps: 2_400 },
      { debtId: 'rate-reset', debtName: 'Saldo pequeño', annualAprBps: 4_800 },
    ]);
  });

  it('validates scheduled APR changes are calendar-valid, ordered, unique and within bounds', () => {
    const base = { ...debts[0]!, rateChanges: [] };
    const invalid = [
      { ...base, rateChanges: [{ effectiveMonth: '2027-13', annualAprBps: 1_200 }] },
      { ...base, rateChanges: [
        { effectiveMonth: '2027-02', annualAprBps: 1_200 },
        { effectiveMonth: '2027-01', annualAprBps: 1_300 },
      ] },
      { ...base, rateChanges: [
        { effectiveMonth: '2027-02', annualAprBps: 1_200 },
        { effectiveMonth: '2027-02', annualAprBps: 1_300 },
      ] },
      { ...base, rateChanges: [{ effectiveMonth: '2027-02', annualAprBps: 100_001 }] },
      { ...base, rateChanges: Array.from({ length: 601 }, (_, index) => ({
        effectiveMonth: String(2000 + Math.floor(index / 12)).padStart(4, '0') + '-' +
          String(index % 12 + 1).padStart(2, '0'),
        annualAprBps: 1_200,
      })) },
    ];
    for (const debt of invalid) {
      expect(() => simulateDebtRepayment(input({ debts: [debt] }), 'snowball')).toThrow(/rateChanges/u);
    }
  });

  it('preserves the original APR for debts without scheduled changes', () => {
    const result = simulateDebtRepayment(input({
      debts: [{ ...debts[0]!, balanceMinor: 12_000, minimumPaymentMinor: 0 }],
      monthlyExtraMinor: 0,
      horizonMonths: 2,
    }), 'snowball');

    expect(result.monthlySchedule.map((row) => row.appliedAprByDebt[0]?.annualAprBps)).toEqual([1_200, 1_200]);
  });

  it('uses stable ordering for equal balances and rates', () => {
    const equal = [
      { ...debts[0]!, id: 'b', balanceMinor: 5_000, annualAprBps: 1_000 },
      { ...debts[1]!, id: 'a', balanceMinor: 5_000, annualAprBps: 1_000 },
    ];
    expect(simulateDebtRepayment(input({ debts: equal }), 'snowball').monthlySchedule)
      .toEqual(simulateDebtRepayment(input({ debts: [...equal].reverse() }), 'snowball').monthlySchedule);
  });
});

describe('capitalized debt fees', () => {
  it('applies past and same-month fees before half-up interest and keeps future months separate', () => {
    const capitalizedFees = [
      { id: 'later', effectiveMonth: '2027-01', amountMinor: 100 },
      { id: 'b', effectiveMonth: '2026-12', amountMinor: 25 },
      { id: 'earlier', effectiveMonth: '2026-11', amountMinor: 100 },
      { id: 'a', effectiveMonth: '2026-12', amountMinor: 25 },
    ];
    const result = simulateDebtRepayment(input({
      debts: [{ ...debts[0]!, balanceMinor: 10_000, capitalizedFees }],
      horizonMonths: 2, monthlyExtraMinor: 0,
    }), 'avalanche');
    const first = result.monthlySchedule[0]!;
    expect(first).toMatchObject({ openingBalanceMinor: 10_000, capitalizedFeesMinor: 150, interestAccruedMinor: 102 });
    expect(first.appliedFees.map((fee) => fee.id)).toEqual(['earlier', 'a', 'b']);
    expect(result.monthlySchedule[1]?.capitalizedFeesMinor).toBe(100);
    expect(result.totalCapitalizedFeesMinor).toBe(250);
    expect(result.debts[0]?.totalCapitalizedFeesMinor).toBe(250);
    for (const row of result.monthlySchedule) {
      expect(row.openingBalanceMinor + row.capitalizedFeesMinor + row.interestAccruedMinor - row.totalPaidMinor).toBe(row.closingBalanceMinor);
    }
  });

  it('does not stop before a fee within the horizon and rejects duplicate fee IDs', () => {
    const fee = { id: 'future', effectiveMonth: '2027-02', amountMinor: 100 };
    const plan = input({ debts: [{ ...debts[0]!, balanceMinor: 200, capitalizedFees: [fee] }], horizonMonths: 3 });
    const result = simulateDebtRepayment(plan, 'snowball');
    expect(result.monthlySchedule.map((row) => row.capitalizedFeesMinor)).toEqual([0, 0, 100]);
    expect(result.estimatedPayoffDate).toBe('2027-02-28');
    expect(() => simulateDebtRepayment({ ...plan, debts: [{ ...plan.debts[0]!, capitalizedFees: [fee, fee] }] }, 'snowball')).toThrow(/duplicate/);
  });
});
