export type Strategy = 'snowball' | 'avalanche' | 'hybrid';
type DebtRepaymentStatus = 'paid_off' | 'horizon_exceeded' | 'non_convergent';
export interface DebtRepaymentMonthlyRow {
  month: string;
  openingBalanceMinor: number;
  interestAccruedMinor: number;
  principalAmortizedMinor: number;
  totalPaidMinor: number;
  closingBalanceMinor: number;
}
export interface DebtRepaymentDebtResult {
  id: string;
  name: string;
  currency: string;
  finalBalanceMinor: number;
  totalInterestAccruedMinor: number;
  totalPaidMinor: number;
  estimatedPayoffDate: string | null;
}
export interface DebtRepaymentScenario {
  status: DebtRepaymentStatus;
  currency: string;
  monthsSimulated: number;
  totalInterestAccruedMinor: number;
  totalPaidMinor: number;
  totalPrincipalAmortizedMinor: number;
  estimatedPayoffDate: string | null;
  warnings: readonly string[];
  monthlySchedule: readonly DebtRepaymentMonthlyRow[];
  debts: readonly DebtRepaymentDebtResult[];
  assumptions: readonly string[];
}
export interface DebtStrategyComparison {
  snowball: DebtRepaymentScenario;
  avalanche: DebtRepaymentScenario;
  hybrid: DebtRepaymentScenario | null;
  warnings: readonly string[];
}
import { formatMoney as sharedFormatMoney } from './finance-format.js';
