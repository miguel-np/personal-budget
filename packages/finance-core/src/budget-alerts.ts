export type BudgetAlertMetric = 'percent_used' | 'remaining_minor' | 'overspend_minor' | 'overspend_percent';
export interface BudgetAlertRule {
  readonly id: string;
  readonly categoryId: string;
  readonly metric: BudgetAlertMetric;
  readonly threshold: number;
  readonly enabled: boolean;
}
export interface BudgetAlertCategory {
  readonly categoryId: string;
  readonly categoryName: string;
  readonly budgetedMinor: number | null;
  readonly spentMinor: number | null;
  readonly netSpentMinor?: number | null;
  readonly netPercentUsed?: number | null;
  readonly availableMinor: number | null;
  readonly state: 'budgeted' | 'zero' | 'unbudgeted' | 'unknown';
  readonly hidden?: boolean;
}
export interface BudgetAlertCandidate {
  readonly ruleId: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly metric: BudgetAlertMetric;
  readonly threshold: number;
  readonly observedValue: number;
  readonly month: string;
  readonly message: string;
}
function validMinor(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function safePercentRatio(assigned: number | null | undefined, netSpent: number | null | undefined) {
  if (!validMinor(assigned) || assigned <= 0 || !validMinor(netSpent) || netSpent < 0) return null;
  const numerator = BigInt(netSpent) * 100n;
  const denominator = BigInt(assigned);
  if (numerator > BigInt(Number.MAX_SAFE_INTEGER) * denominator) return null;
  return { numerator, denominator };
}

/** Consumption of a positive monthly assignment by confirmed non-negative net spending. */
export function budgetNetPercent(assigned: number | null | undefined, netSpent: number | null | undefined): number | null {
  const ratio = safePercentRatio(assigned, netSpent);
  return ratio ? Number(ratio.numerator / ratio.denominator) + Number(ratio.numerator % ratio.denominator) / Number(ratio.denominator) : null;
}

/** Integer threshold observation rounded exactly; no unsafe currency multiplication. */
export function roundedBudgetNetPercent(assigned: number | null | undefined, netSpent: number | null | undefined): number | null {
  const ratio = safePercentRatio(assigned, netSpent);
  return ratio ? Number((ratio.numerator * 2n + ratio.denominator) / (ratio.denominator * 2n)) : null;
}

function observedMetric(metric: BudgetAlertMetric, assigned: number, netSpent: number): number | null {
  if (metric === 'percent_used') return roundedBudgetNetPercent(assigned, netSpent);
  if (metric === 'remaining_minor') {
    const difference = assigned - netSpent;
    return validMinor(difference) ? difference : null;
  }
  const overrun = netSpent > assigned ? netSpent - assigned : 0;
  if (metric === 'overspend_minor') return overrun;
  return netSpent < 0 ? null : roundedBudgetNetPercent(assigned, overrun);
}
/** Evaluate monthly thresholds using the exact budget values returned by Actual. */
export function evaluateBudgetAlertRules(
  rules: readonly BudgetAlertRule[],
  categories: readonly BudgetAlertCategory[],
  month: string,
): readonly BudgetAlertCandidate[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('month must use YYYY-MM.');
  const categoryById = new Map(categories.map((category) => [category.categoryId, category]));
  const results: BudgetAlertCandidate[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (!Number.isSafeInteger(rule.threshold) || rule.threshold < 0) throw new RangeError('Alert threshold must be a non-negative safe integer.');
    if (!['percent_used', 'remaining_minor', 'overspend_minor', 'overspend_percent'].includes(rule.metric)) throw new RangeError('Alert metric is invalid.');
    if (rule.metric === 'percent_used' && (rule.threshold < 1 || rule.threshold > 500)) throw new RangeError('Consumption percentage threshold must be between 1 and 500.');
    if ((rule.metric === 'percent_used' || rule.metric === 'overspend_percent') && (rule.threshold < 1 || rule.threshold > 500)) throw new RangeError('Percentage threshold must be between 1 and 500.');
    if (rule.metric === 'overspend_minor' && rule.threshold < 1) throw new RangeError('Overspend threshold must be greater than zero.');
    const category = categoryById.get(rule.categoryId);
    if (!category || category.hidden || (category.state !== 'budgeted' && category.state !== 'zero') ||
        !validMinor(category.budgetedMinor) || category.budgetedMinor < 0 || !validMinor(category.netSpentMinor)) continue;
    if (category.state === 'zero' ? category.budgetedMinor !== 0 : category.budgetedMinor === 0) continue;
    const observedValue = observedMetric(rule.metric, category.budgetedMinor, category.netSpentMinor);
    if (observedValue === null) continue;
    const triggered = rule.metric === 'remaining_minor' ? observedValue <= rule.threshold : observedValue >= rule.threshold;
    if (!triggered) continue;
    const message = rule.metric === 'percent_used'
      ? 'Has consumido el ' + observedValue + ' % del presupuesto de ' + category.categoryName + '.'
      : rule.metric === 'overspend_percent'
        ? 'El gasto supera el presupuesto de ' + category.categoryName + ' en un ' + observedValue + ' %.'
        : rule.metric === 'remaining_minor'
          ? 'El importe restante de la asignación del mes de ' + category.categoryName + ' es ' + observedValue + ' unidades menores.'
          : 'El gasto supera el presupuesto de ' + category.categoryName + ' en ' + observedValue + ' unidades menores.';
    results.push({
      ruleId: rule.id, categoryId: category.categoryId, categoryName: category.categoryName,
      metric: rule.metric, threshold: rule.threshold, observedValue, month, message,
    });
  }
  return results.sort((a, b) => a.categoryName.localeCompare(b.categoryName) || a.ruleId.localeCompare(b.ruleId));
}
