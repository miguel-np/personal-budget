export const MAX_DEBT_SIMULATION_HORIZON_MONTHS = 600;
export const MAX_DEBT_PORTFOLIO_SIZE = 50;
export const MAX_DEBT_ANNUAL_APR_BPS = 100_000;

export type DebtRepaymentStrategy = 'snowball' | 'avalanche' | 'hybrid';
export type DebtRepaymentStatus = 'paid_off' | 'horizon_exceeded' | 'non_convergent';

export interface DebtAprChange {
  readonly effectiveMonth: string;
  readonly annualAprBps: number;
}

export interface DebtCapitalizedFee {
  readonly id: string;
  readonly effectiveMonth: string;
  readonly amountMinor: number;
  readonly description?: string | undefined;
}

export interface AppliedDebtFee extends DebtCapitalizedFee {
  readonly debtId: string;
  readonly debtName: string;
}

export interface AppliedDebtApr {
  readonly debtId: string;
  readonly debtName: string;
  readonly annualAprBps: number;
}

export interface DebtAmortizationDebt {
  readonly id: string;
  readonly name: string;
  readonly currency: string;
  readonly balanceMinor: number;
  /** Annual nominal APR in basis points: 1 bp = 0.01 percentage points. */
  readonly annualAprBps: number;
  readonly minimumPaymentMinor: number;
  /** Optional, manually entered APR changes; each change applies from its calendar month. */
  readonly rateChanges?: readonly DebtAprChange[];
  readonly capitalizedFees?: readonly DebtCapitalizedFee[];
}

export interface DebtRepaymentInput {
  readonly debts: readonly DebtAmortizationDebt[];
  readonly currency: string;
  /** First calendar month included in the projection, in YYYY-MM format. */
  readonly startMonth: string;
  readonly monthlyExtraMinor: number;
  readonly horizonMonths: number;
}

export interface DebtRepaymentMonthlyRow {
  readonly month: string;
  readonly openingBalanceMinor: number;
  readonly capitalizedFeesMinor: number;
  readonly appliedFees: readonly AppliedDebtFee[];
  readonly interestAccruedMinor: number;
  readonly minimumPaymentsMinor: number;
  /** Includes the user extra and minimum payments released by debts already paid off. */
  readonly additionalPaymentsMinor: number;
  readonly totalPaidMinor: number;
  readonly principalAmortizedMinor: number;
  readonly closingBalanceMinor: number;
  readonly appliedAprByDebt: readonly AppliedDebtApr[];
}

export interface DebtRepaymentDebtResult {
  readonly id: string;
  readonly name: string;
  readonly currency: string;
  readonly initialBalanceMinor: number;
  readonly annualAprBps: number;
  readonly rateChanges: readonly DebtAprChange[];
  readonly minimumPaymentMinor: number;
  readonly finalBalanceMinor: number;
  readonly totalCapitalizedFeesMinor: number;
  readonly totalInterestAccruedMinor: number;
  readonly totalPrincipalAmortizedMinor: number;
  readonly totalPaidMinor: number;
  readonly estimatedPayoffDate: string | null;
}

export interface DebtRepaymentScenario {
  readonly strategy: DebtRepaymentStrategy;
  readonly status: DebtRepaymentStatus;
  readonly currency: string;
  readonly startMonth: string;
  readonly horizonMonths: number;
  readonly monthsSimulated: number;
  readonly initialBalanceMinor: number;
  readonly finalBalanceMinor: number;
  readonly monthlyMinimumBudgetMinor: number;
  readonly monthlyExtraMinor: number;
  readonly monthlyPaymentBudgetMinor: number;
  readonly priorityOrder: readonly string[];
  readonly totalCapitalizedFeesMinor: number;
  readonly totalInterestAccruedMinor: number;
  readonly totalPrincipalAmortizedMinor: number;
  readonly totalPaidMinor: number;
  readonly estimatedPayoffDate: string | null;
  readonly debts: readonly DebtRepaymentDebtResult[];
  readonly monthlySchedule: readonly DebtRepaymentMonthlyRow[];
  readonly assumptions: readonly string[];
  readonly warnings: readonly string[];
}

export interface DebtStrategyComparison {
  readonly currency: string;
  readonly startMonth: string;
  readonly monthlyExtraMinor: number;
  readonly horizonMonths: number;
  readonly snowball: DebtRepaymentScenario;
  readonly avalanche: DebtRepaymentScenario;
  /** Null until the user explicitly selects the debt to liquidate first. */
  readonly hybrid: DebtRepaymentScenario | null;
  readonly assumptions: readonly string[];
  readonly warnings: readonly string[];
}

interface MutableDebtState {
  readonly debt: DebtAmortizationDebt;
  balanceMinor: number;
  totalCapitalizedFeesMinor: number;
  totalInterestAccruedMinor: number;
  totalPrincipalAmortizedMinor: number;
  totalPaidMinor: number;
  payoffDate: string | null;
}

function safeMinor(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(label + ' must be a non-negative safe integer in minor currency units.');
  }
}

function addSafe(left: number, right: number, label: string): number {
  const result = left + right;
  safeMinor(result, label);
  return result;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function monthIndex(month: string): number {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('startMonth must use YYYY-MM.');
  const year = Number(month.slice(0, 4));
  if (year < 1900 || year > 9999) throw new RangeError('startMonth is outside the supported calendar range.');
  return year * 12 + Number(month.slice(5, 7)) - 1;
}

function monthKey(index: number): string {
  const year = Math.floor(index / 12);
  const month = index % 12 + 1;
  if (year < 1900 || year > 9999) throw new RangeError('Debt simulation horizon is outside supported calendar years.');
  return String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0');
}

function monthEndDate(month: string): string {
  const [year, value] = month.split('-').map(Number);
  return new Date(Date.UTC(year!, value!, 0)).toISOString().slice(0, 10);
}

function annualAprForMonth(debt: DebtAmortizationDebt, month: string): number {
  let annualAprBps = debt.annualAprBps;
  for (const change of debt.rateChanges ?? []) {
    if (change.effectiveMonth > month) break;
    annualAprBps = change.annualAprBps;
  }
  return annualAprBps;
}

function monthlyInterest(balanceMinor: number, annualAprBps: number): number {
  const numerator = BigInt(balanceMinor) * BigInt(annualAprBps);
  const denominator = 120_000n;
  const rounded = (numerator + denominator / 2n) / denominator;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Estimated monthly interest exceeds the safe integer range.');
  }
  return Number(rounded);
}

function validateScheduledAprChanges(changes: readonly DebtAprChange[] | undefined): void {
  const scheduled = changes ?? [];
  if (scheduled.length > MAX_DEBT_SIMULATION_HORIZON_MONTHS) {
    throw new RangeError('rateChanges cannot contain more than ' + MAX_DEBT_SIMULATION_HORIZON_MONTHS + ' entries.');
  }
  let previousMonth = '';
  for (const change of scheduled) {
    try {
      monthIndex(change.effectiveMonth);
    } catch {
      throw new RangeError('rateChanges effectiveMonth must be a valid YYYY-MM calendar month.');
    }
    if (change.effectiveMonth <= previousMonth) {
      throw new RangeError('rateChanges must use unique effective months in ascending order.');
    }
    if (!Number.isInteger(change.annualAprBps) || change.annualAprBps < 0 ||
        change.annualAprBps > MAX_DEBT_ANNUAL_APR_BPS) {
      throw new RangeError('rateChanges APR must be an integer from 0 to ' + MAX_DEBT_ANNUAL_APR_BPS + '.');
    }
    previousMonth = change.effectiveMonth;
  }
}

function validateCapitalizedFees(fees: readonly DebtCapitalizedFee[]): void {
  if (fees.length > 600) throw new RangeError('A debt may have at most 600 capitalized fees.');
  const ids = new Set<string>();
  for (const fee of fees) {
    monthIndex(fee.effectiveMonth);
    safeMinor(fee.amountMinor, 'Capitalized fee');
    if (!fee.amountMinor || !fee.id.trim() || fee.id.length > 128 || ids.has(fee.id) || (fee.description?.length ?? 0) > 160) {
      throw new RangeError('Invalid or duplicate capitalized debt fee.');
    }
    ids.add(fee.id);
  }
}

function scheduleDebtFees(input: DebtRepaymentInput): ReadonlyMap<number, readonly AppliedDebtFee[]> {
  const start = monthIndex(input.startMonth);
  const fees = new Map<number, AppliedDebtFee[]>();
  for (const debt of input.debts) {
    for (const fee of debt.capitalizedFees ?? []) {
      const period = Math.max(0, monthIndex(fee.effectiveMonth) - start);
      if (period >= input.horizonMonths) continue;
      const event = { ...fee, debtId: debt.id, debtName: debt.name };
      const list = fees.get(period);
      if (list) list.push(event);
      else fees.set(period, [event]);
    }
  }
  for (const events of fees.values()) events.sort((left, right) =>
    compareText(left.effectiveMonth, right.effectiveMonth) || compareText(left.debtId, right.debtId) || compareText(left.id, right.id));
  return fees;
}

function validateDebtRepaymentInput(input: DebtRepaymentInput): void {
  if (!/^[A-Z]{3}$/.test(input.currency)) throw new RangeError('currency must be a three-letter uppercase code.');
  monthIndex(input.startMonth);
  safeMinor(input.monthlyExtraMinor, 'monthlyExtraMinor');
  if (!Number.isInteger(input.horizonMonths) || input.horizonMonths < 1 ||
      input.horizonMonths > MAX_DEBT_SIMULATION_HORIZON_MONTHS) {
    throw new RangeError('horizonMonths must be an integer from 1 to ' + MAX_DEBT_SIMULATION_HORIZON_MONTHS + '.');
  }
  if (input.debts.length < 1 || input.debts.length > MAX_DEBT_PORTFOLIO_SIZE) {
    throw new RangeError('A debt simulation must contain between 1 and ' + MAX_DEBT_PORTFOLIO_SIZE + ' debts.');
  }
  const ids = new Set<string>();
  for (const debt of input.debts) {
    if (!debt.id || debt.id.length > 128 || ids.has(debt.id)) throw new RangeError('Debt IDs must be non-empty, unique values.');
    ids.add(debt.id);
    if (!debt.name.trim() || debt.name.trim().length > 100) throw new RangeError('Debt name must contain 1 to 100 characters.');
    if (debt.currency !== input.currency) throw new RangeError('All debts in a simulation must use the selected currency.');
    if (!/^[A-Z]{3}$/.test(debt.currency)) throw new RangeError('Debt currency must be a three-letter uppercase code.');
    safeMinor(debt.balanceMinor, 'balanceMinor');
    safeMinor(debt.minimumPaymentMinor, 'minimumPaymentMinor');
    if (!Number.isInteger(debt.annualAprBps) || debt.annualAprBps < 0 ||
        debt.annualAprBps > MAX_DEBT_ANNUAL_APR_BPS) {
      throw new RangeError('annualAprBps must be an integer from 0 to ' + MAX_DEBT_ANNUAL_APR_BPS + '.');
    }
    validateScheduledAprChanges(debt.rateChanges);
    validateCapitalizedFees(debt.capitalizedFees ?? []);
  }
}

function orderDebtPriority(
  debts: readonly DebtAmortizationDebt[],
  strategy: DebtRepaymentStrategy,
  firstDebt: DebtAmortizationDebt | undefined,
  startMonth: string,
): DebtAmortizationDebt[] {
  return [...debts].sort((left, right) => {
    const leftApr = annualAprForMonth(left, startMonth);
    const rightApr = annualAprForMonth(right, startMonth);
    if (strategy === 'hybrid' && left.id === firstDebt?.id) return right.id === firstDebt?.id ? 0 : -1;
    if (strategy === 'hybrid' && right.id === firstDebt?.id) return 1;
    if (strategy === 'snowball') {
      return left.balanceMinor - right.balanceMinor ||
        rightApr - leftApr || compareText(left.id, right.id);
    }
    return rightApr - leftApr ||
      left.balanceMinor - right.balanceMinor || compareText(left.id, right.id);
  });
}

interface DebtPeriodSimulation {
  readonly monthlySchedule: readonly DebtRepaymentMonthlyRow[];
  readonly warnings: Set<string>;
  readonly totalFees: number;
  readonly totalInterest: number;
  readonly totalPrincipal: number;
  readonly totalPaid: number;
  readonly estimatedPayoffDate: string | null;
}

function simulateDebtPeriods(
  input: DebtRepaymentInput,
  state: MutableDebtState[],
  priority: readonly DebtAmortizationDebt[],
  paymentBudget: number,
  feesByPeriod: ReadonlyMap<number, readonly AppliedDebtFee[]>,
): DebtPeriodSimulation {
  const monthlySchedule: DebtRepaymentMonthlyRow[] = [];
  const warnings = new Set<string>();
  let totalFees = 0;
  let totalInterest = 0;
  let totalPrincipal = 0;
  let totalPaid = 0;
  let estimatedPayoffDate: string | null = null;
  const firstMonthFeeDebts = new Set((feesByPeriod.get(0) ?? []).map((fee) => fee.debtId));
  const startIndex = monthIndex(input.startMonth);
  const stateById = new Map(state.map((item) => [item.debt.id, item]));
  const lastFeePeriod = Math.max(-1, ...feesByPeriod.keys());

  for (let period = 0; period < input.horizonMonths; period += 1) {
    const month = monthKey(startIndex + period);
    const openingBalance = state.reduce((sum, item) => addSafe(sum, item.balanceMinor, 'opening portfolio balance'), 0);
    const appliedFees = feesByPeriod.get(period) ?? [];
    let capitalizedFeesMinor = 0;
    for (const fee of appliedFees) {
      const item = stateById.get(fee.debtId)!;
      item.balanceMinor = addSafe(item.balanceMinor, fee.amountMinor, 'balance after capitalized fee');
      item.totalCapitalizedFeesMinor = addSafe(item.totalCapitalizedFeesMinor, fee.amountMinor, 'debt capitalized fees');
      item.payoffDate = null;
      capitalizedFeesMinor = addSafe(capitalizedFeesMinor, fee.amountMinor, 'monthly capitalized fees');
    }
    totalFees = addSafe(totalFees, capitalizedFeesMinor, 'portfolio capitalized fees');
    if (capitalizedFeesMinor > 0) warnings.add('Los cargos capitalizados aumentan el saldo y pueden generar intereses desde el mes en que se aplican.');
    const appliedAprByDebt = state.map((item) => ({
      debtId: item.debt.id,
      debtName: item.debt.name,
      annualAprBps: annualAprForMonth(item.debt, month),
    }));
    const aprById = new Map(appliedAprByDebt.map((item) => [item.debtId, item.annualAprBps]));
    const interestById = new Map<string, number>();
    const minimumPaidById = new Map<string, number>();
    const additionalPaidById = new Map<string, number>();
    let interestThisMonth = 0;
    let minimumPaidThisMonth = 0;
    let newDebtMinimums = 0;

    for (const item of state) {
      const interest = monthlyInterest(item.balanceMinor, aprById.get(item.debt.id)!);
      const due = addSafe(item.balanceMinor, interest, 'debt balance including interest');
      const minimumPaid = Math.min(item.debt.minimumPaymentMinor, due);
      item.balanceMinor = due - minimumPaid;
      item.totalInterestAccruedMinor = addSafe(item.totalInterestAccruedMinor, interest, 'debt accrued interest');
      interestById.set(item.debt.id, interest);
      minimumPaidById.set(item.debt.id, minimumPaid);
      additionalPaidById.set(item.debt.id, 0);
      interestThisMonth = addSafe(interestThisMonth, interest, 'monthly accrued interest');
      minimumPaidThisMonth = addSafe(minimumPaidThisMonth, minimumPaid, 'monthly minimum payments');
      if (item.debt.balanceMinor === 0 && !firstMonthFeeDebts.has(item.debt.id)) {
        newDebtMinimums = addSafe(newDebtMinimums, minimumPaid, 'minimums on debts introduced after start');
      }
      if (item.debt.minimumPaymentMinor < interest && item.debt.balanceMinor > 0) {
        warnings.add('El pago mínimo por sí solo no cubre el interés estimado de «' + item.debt.name + '» en algunos periodos; revisa si la asignación adicional compensa la diferencia.');
      }
    }

    // The total budget stays constant. Minimum payments released by a debt
    // paid in full become available to the next debt in the same period.
    let additionalPool = paymentBudget + newDebtMinimums - minimumPaidThisMonth;
    for (const debt of priority) {
      if (additionalPool <= 0) break;
      const item = state.find((candidate) => candidate.debt.id === debt.id)!;
      if (item.balanceMinor <= 0) continue;
      const paid = Math.min(item.balanceMinor, additionalPool);
      item.balanceMinor -= paid;
      additionalPaidById.set(debt.id, paid);
      additionalPool -= paid;
    }

    let principalThisMonth = 0;
    let paidThisMonth = minimumPaidThisMonth;
    for (const item of state) {
      const minimumPaid = minimumPaidById.get(item.debt.id)!;
      const additionalPaid = additionalPaidById.get(item.debt.id)!;
      const paid = addSafe(minimumPaid, additionalPaid, 'debt monthly payment');
      const interest = interestById.get(item.debt.id)!;
      const interestCovered = Math.min(paid, interest);
      const principalPaid = Math.max(0, paid - interestCovered);
      item.totalPaidMinor = addSafe(item.totalPaidMinor, paid, 'debt total paid');
      item.totalPrincipalAmortizedMinor = addSafe(item.totalPrincipalAmortizedMinor, principalPaid, 'debt principal amortized');
      principalThisMonth = addSafe(principalThisMonth, principalPaid, 'monthly principal amortized');
      paidThisMonth = addSafe(paidThisMonth, additionalPaid, 'monthly total paid');
      if (item.balanceMinor === 0 && item.payoffDate === null && paid > 0) {
        item.payoffDate = monthEndDate(month);
      }
    }
    totalInterest = addSafe(totalInterest, interestThisMonth, 'portfolio accrued interest');
    totalPrincipal = addSafe(totalPrincipal, principalThisMonth, 'portfolio principal amortized');
    totalPaid = addSafe(totalPaid, paidThisMonth, 'portfolio total paid');
    const closingBalance = state.reduce((sum, item) => addSafe(sum, item.balanceMinor, 'closing portfolio balance'), 0);
    monthlySchedule.push({
      month, openingBalanceMinor: openingBalance, capitalizedFeesMinor, appliedFees, interestAccruedMinor: interestThisMonth,
      minimumPaymentsMinor: minimumPaidThisMonth,
      additionalPaymentsMinor: paidThisMonth - minimumPaidThisMonth,
      totalPaidMinor: paidThisMonth, principalAmortizedMinor: principalThisMonth,
      closingBalanceMinor: closingBalance,
      appliedAprByDebt,
    });
    if (closingBalance === 0 && period >= lastFeePeriod) {
      estimatedPayoffDate = monthEndDate(month);
      break;
    }
  }

  return { monthlySchedule, warnings, totalFees, totalInterest, totalPrincipal, totalPaid, estimatedPayoffDate };
}

/**
 * Simulates one repayment strategy using exact integer arithmetic for all money
 * and interest calculations. Interest is accrued on the opening balance, then
 * minimum payments are applied, then the remaining fixed monthly budget is
 * distributed according to a stable priority order.
 */
export function simulateDebtRepayment(
  input: DebtRepaymentInput,
  strategy: DebtRepaymentStrategy,
  hybridFirstDebtId?: string | null,
): DebtRepaymentScenario {
  validateDebtRepaymentInput(input);
  if (!['snowball', 'avalanche', 'hybrid'].includes(strategy)) {
    throw new RangeError('Unsupported debt repayment strategy.');
  }
  const firstDebt = strategy === 'hybrid'
    ? input.debts.find((debt) => debt.id === hybridFirstDebtId)
    : undefined;
  if (strategy === 'hybrid' && !firstDebt) {
    throw new RangeError('Hybrid repayment requires an explicitly selected active debt.');
  }

  const debts = [...input.debts];
  const feesByPeriod = scheduleDebtFees(input);
  const firstMonthFeeDebts = new Set((feesByPeriod.get(0) ?? []).map((fee) => fee.debtId));
  const minimumBudget = debts.filter((debt) => debt.balanceMinor > 0 || firstMonthFeeDebts.has(debt.id)).reduce((total, debt) => addSafe(total, debt.minimumPaymentMinor, 'monthly minimum budget'), 0);
  const paymentBudget = addSafe(minimumBudget, input.monthlyExtraMinor, 'monthly payment budget');
  const state = [...debts].sort((left, right) => compareText(left.id, right.id)).map((debt): MutableDebtState => ({
    debt, balanceMinor: debt.balanceMinor, totalCapitalizedFeesMinor: 0, totalInterestAccruedMinor: 0,
    totalPrincipalAmortizedMinor: 0, totalPaidMinor: 0, payoffDate: null,
  }));
  const initialBalance = debts.reduce((total, debt) => addSafe(total, debt.balanceMinor, 'initial portfolio balance'), 0);
  const priority = orderDebtPriority(debts, strategy, firstDebt, input.startMonth);

  if (initialBalance === 0 && feesByPeriod.size === 0) {
    return {
      strategy, status: 'paid_off', currency: input.currency, startMonth: input.startMonth,
      horizonMonths: input.horizonMonths, monthsSimulated: 0, initialBalanceMinor: 0,
      finalBalanceMinor: 0, monthlyMinimumBudgetMinor: minimumBudget,
      monthlyExtraMinor: input.monthlyExtraMinor, monthlyPaymentBudgetMinor: paymentBudget,
      priorityOrder: priority.map((debt) => debt.id),
      totalCapitalizedFeesMinor: 0, totalInterestAccruedMinor: 0, totalPrincipalAmortizedMinor: 0, totalPaidMinor: 0,
      estimatedPayoffDate: null,
      debts: state.map((item) => ({
        id: item.debt.id, name: item.debt.name, currency: item.debt.currency,
        initialBalanceMinor: item.debt.balanceMinor, annualAprBps: item.debt.annualAprBps,
        rateChanges: item.debt.rateChanges ?? [],
        minimumPaymentMinor: item.debt.minimumPaymentMinor, finalBalanceMinor: 0,
        totalCapitalizedFeesMinor: 0, totalInterestAccruedMinor: 0, totalPrincipalAmortizedMinor: 0,
        totalPaidMinor: 0, estimatedPayoffDate: null,
      })),
      monthlySchedule: [], assumptions: debtRepaymentAssumptions(), warnings: [],
    };
  }

  const simulation = simulateDebtPeriods(input, state, priority, paymentBudget, feesByPeriod);
  const { monthlySchedule, warnings, totalFees, totalInterest, totalPrincipal, totalPaid, estimatedPayoffDate } = simulation;
  const finalBalance = state.reduce((sum, item) => addSafe(sum, item.balanceMinor, 'final portfolio balance'), 0);
  const status: DebtRepaymentStatus = finalBalance === 0
    ? 'paid_off'
    : finalBalance >= initialBalance ? 'non_convergent' : 'horizon_exceeded';
  if (status === 'non_convergent') {
    warnings.add('El saldo total no disminuye dentro del horizonte simulado. Revisa los pagos mínimos y el importe adicional.');
  } else if (status === 'horizon_exceeded') {
    warnings.add('Quedan saldos pendientes al terminar el horizonte simulado de ' + input.horizonMonths + ' meses.');
  }

  return {
    strategy, status, currency: input.currency, startMonth: input.startMonth,
    horizonMonths: input.horizonMonths, monthsSimulated: monthlySchedule.length,
    initialBalanceMinor: initialBalance, finalBalanceMinor: finalBalance,
    monthlyMinimumBudgetMinor: minimumBudget, monthlyExtraMinor: input.monthlyExtraMinor,
    monthlyPaymentBudgetMinor: paymentBudget, priorityOrder: priority.map((debt) => debt.id),
    totalCapitalizedFeesMinor: totalFees,
    totalInterestAccruedMinor: totalInterest,
    totalPrincipalAmortizedMinor: totalPrincipal, totalPaidMinor: totalPaid,
    estimatedPayoffDate,
    debts: state.map((item) => ({
      id: item.debt.id, name: item.debt.name, currency: item.debt.currency,
      initialBalanceMinor: item.debt.balanceMinor, annualAprBps: item.debt.annualAprBps,
      rateChanges: item.debt.rateChanges ?? [],
      minimumPaymentMinor: item.debt.minimumPaymentMinor, finalBalanceMinor: item.balanceMinor,
      totalCapitalizedFeesMinor: item.totalCapitalizedFeesMinor,
      totalInterestAccruedMinor: item.totalInterestAccruedMinor,
      totalPrincipalAmortizedMinor: item.totalPrincipalAmortizedMinor,
      totalPaidMinor: item.totalPaidMinor, estimatedPayoffDate: item.payoffDate,
    })),
    monthlySchedule, assumptions: debtRepaymentAssumptions(), warnings: [...warnings],
  };
}

export function compareDebtRepaymentStrategies(
  input: DebtRepaymentInput,
  hybridFirstDebtId?: string | null,
): DebtStrategyComparison {
  validateDebtRepaymentInput(input);
  const snowball = simulateDebtRepayment(input, 'snowball');
  const avalanche = simulateDebtRepayment(input, 'avalanche');
  const hybrid = hybridFirstDebtId
    ? simulateDebtRepayment(input, 'hybrid', hybridFirstDebtId)
    : null;
  return {
    currency: input.currency, startMonth: input.startMonth,
    monthlyExtraMinor: input.monthlyExtraMinor, horizonMonths: input.horizonMonths,
    snowball, avalanche, hybrid,
    assumptions: debtRepaymentAssumptions(),
    warnings: hybrid === null
      ? ['La estrategia híbrida requiere elegir expresamente una deuda inicial.']
      : [],
  };
}

function debtRepaymentAssumptions(): readonly string[] {
  return [
    'El interés estimado se calcula mensualmente sobre el saldo al inicio del periodo, más los cargos capitalizados aplicables: APR nominal anual aplicable / 12.',
    'Los cambios de APR programados se aplican desde el mes efectivo, antes de calcular el interés de ese mes; sin cambios se mantiene el APR inicial.',
    'Las estrategias avalancha e híbrida ordenan las deudas por el APR vigente al inicio de la simulación; el orden permanece fijo durante todo el escenario.',
    'El interés se redondea una vez por deuda y mes a la unidad monetaria menor más próxima; los empates se redondean hacia arriba.',
    'El interés se aplica antes de los pagos mínimos y del pago adicional; cada pago cubre primero el interés acumulado y después el principal.',
    'El presupuesto mensual se basa en los pagos mínimos iniciales más el importe adicional. Las cuotas liberadas se redistribuyen. Si un cargo activa una deuda con saldo inicialmente cero, se incorpora su mínimo cuando corresponda.',
    'El pago final se limita al saldo pendiente; la fecha estimada corresponde al último día del mes de liquidación.',
    'No se modelan comisiones, nuevas disposiciones, impagos, promociones ni condiciones contractuales especiales; los cambios de APR deben introducirse manualmente.',
  ];
}
