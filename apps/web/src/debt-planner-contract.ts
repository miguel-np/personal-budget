export type Strategy = 'snowball' | 'avalanche' | 'hybrid';
type DebtRepaymentStatus = 'paid_off' | 'horizon_exceeded' | 'non_convergent';

export interface DebtRateChange {
  effectiveMonth: string;
  annualAprBps: number;
}

export interface AppliedDebtApr {
  debtId: string;
  debtName: string;
  annualAprBps: number;
}

export interface DebtRepaymentMonthlyRow {
  month: string;
  openingBalanceMinor: number;
  interestAccruedMinor: number;
  minimumPaymentsMinor: number;
  additionalPaymentsMinor: number;
  principalAmortizedMinor: number;
  totalPaidMinor: number;
  closingBalanceMinor: number;
  appliedAprByDebt: readonly AppliedDebtApr[];
}
export interface DebtRepaymentDebtResult {
  id: string;
  name: string;
  currency: string;
  initialBalanceMinor: number;
  annualAprBps: number;
  rateChanges: readonly DebtRateChange[];
  minimumPaymentMinor: number;
  finalBalanceMinor: number;
  totalInterestAccruedMinor: number;
  totalPrincipalAmortizedMinor: number;
  totalPaidMinor: number;
  estimatedPayoffDate: string | null;
}
export interface DebtRepaymentScenario {
  strategy: Strategy;
  status: DebtRepaymentStatus;
  currency: string;
  startMonth: string;
  horizonMonths: number;
  monthsSimulated: number;
  initialBalanceMinor: number;
  finalBalanceMinor: number;
  monthlyMinimumBudgetMinor: number;
  monthlyExtraMinor: number;
  monthlyPaymentBudgetMinor: number;
  priorityOrder: readonly string[];
  totalInterestAccruedMinor: number;
  totalPrincipalAmortizedMinor: number;
  totalPaidMinor: number;
  estimatedPayoffDate: string | null;
  warnings: readonly string[];
  monthlySchedule: readonly DebtRepaymentMonthlyRow[];
  debts: readonly DebtRepaymentDebtResult[];
  assumptions: readonly string[];
}
export interface DebtStrategyComparison {
  currency: string;
  startMonth: string;
  monthlyExtraMinor: number;
  horizonMonths: number;
  snowball: DebtRepaymentScenario;
  avalanche: DebtRepaymentScenario;
  hybrid: DebtRepaymentScenario | null;
  warnings: readonly string[];
}
