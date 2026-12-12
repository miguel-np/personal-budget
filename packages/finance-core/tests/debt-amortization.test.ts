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

  it('uses stable ordering for equal balances and rates', () => {
    const equal = [
      { ...debts[0]!, id: 'b', balanceMinor: 5_000, annualAprBps: 1_000 },
      { ...debts[1]!, id: 'a', balanceMinor: 5_000, annualAprBps: 1_000 },
    ];
    expect(simulateDebtRepayment(input({ debts: equal }), 'snowball').monthlySchedule)
      .toEqual(simulateDebtRepayment(input({ debts: [...equal].reverse() }), 'snowball').monthlySchedule);
  });
});
