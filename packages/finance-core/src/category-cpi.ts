export interface CpiComparisonInput {
  readonly previousExpenseMinor: number;
  readonly currentExpenseMinor: number;
  readonly previousIndex: number | null;
  readonly currentIndex: number | null;
}

function isPositiveIndex(value: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Relative change using same-base index levels. No estimate when either spending amount is unobserved, zero or negative. */
export function compareCategoryCpi(input: CpiComparisonInput) {
  const { previousExpenseMinor, currentExpenseMinor, previousIndex, currentIndex } = input;
  if (!Number.isSafeInteger(previousExpenseMinor) || !Number.isSafeInteger(currentExpenseMinor) ||
      previousExpenseMinor <= 0 || currentExpenseMinor <= 0 || !isPositiveIndex(previousIndex) || !isPositiveIndex(currentIndex)) {
    return null;
  }
  const expenseRatio = currentExpenseMinor / previousExpenseMinor;
  const indexRatio = currentIndex / previousIndex;
  const nominalPercent = (expenseRatio - 1) * 100;
  const indexPercent = (indexRatio - 1) * 100;
  const adjustedPercent = (expenseRatio / indexRatio - 1) * 100;
  return [nominalPercent, indexPercent, adjustedPercent].every(Number.isFinite)
    ? { nominalPercent, indexPercent, adjustedPercent } : null;
}

/** Average the observed index levels of exactly the requested months, without rounding or imputation. */
export function meanMonthlyCpi(months: readonly string[], observations: readonly { period: string; value: number | null }[]): number | null {
  const values = new Map<string, number>();
  const requested = new Set(months);
  for (const { period, value } of observations) {
    if (!requested.has(period)) continue;
    if (values.has(period) || !isPositiveIndex(value)) return null;
    values.set(period, value);
  }
  if (!months.length || requested.size !== months.length || values.size !== months.length) return null;
  const mean = months.reduce((sum, month) => sum + values.get(month)! / months.length, 0);
  return isPositiveIndex(mean) ? mean : null;
}
