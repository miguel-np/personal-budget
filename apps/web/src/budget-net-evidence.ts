/** Browser checks of explicit signed budget evidence; never derives a display value from legacy magnitudes. */
export interface BudgetNetEvidence {
  readonly budgetedMinor: number | null;
  readonly netSpentMinor?: number | null;
  readonly netPercentUsed?: number | null;
  readonly state?: 'budgeted' | 'zero' | 'unbudgeted' | 'unknown';
}

export function budgetKnownMinor(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function safeRatio(assigned: number | null, spent: number | null) {
  if (assigned === null || assigned <= 0 || spent === null || spent < 0) return null;
  const numerator = BigInt(spent) * 100n;
  const denominator = BigInt(assigned);
  if (numerator > BigInt(Number.MAX_SAFE_INTEGER) * denominator) return null;
  return { numerator, denominator };
}

function roundedRatio(assigned: number, spent: number): number | null {
  const ratio = safeRatio(assigned, spent);
  return ratio ? Number((ratio.numerator * 2n + ratio.denominator) / (ratio.denominator * 2n)) : null;
}

export function verifiedBudgetRatio(category: BudgetNetEvidence): { percent: number; rounded: number } | null {
  if (category.state !== 'budgeted') return null;
  const ratio = safeRatio(budgetKnownMinor(category.budgetedMinor), budgetKnownMinor(category.netSpentMinor));
  if (!ratio) return null;
  // Match the explicit API number and exact threshold rounding, not a computed fallback for display.
  const percent = category.netPercentUsed;
  if (typeof percent !== 'number' || percent !== Number(ratio.numerator / ratio.denominator) + Number(ratio.numerator % ratio.denominator) / Number(ratio.denominator)) return null;
  return { percent, rounded: Number((ratio.numerator * 2n + ratio.denominator) / (ratio.denominator * 2n)) };
}

export function unavailableBudgetRatio(category: BudgetNetEvidence): string {
  const assigned = budgetKnownMinor(category.budgetedMinor);
  const spent = budgetKnownMinor(category.netSpentMinor);
  if (spent === null || assigned === null || category.state === 'unknown') return 'Desconocido';
  return spent < 0 || assigned <= 0 || category.state === 'unbudgeted' ? 'No aplicable' : 'Desconocido';
}

interface BudgetRuleEvidence { readonly metric: string; readonly threshold: number; readonly enabled: boolean; }

/** Verify a returned current event against the exact saved rule and signed category, without evaluating absent metadata. */
function knownRuleAmounts(rule: BudgetRuleEvidence, category: BudgetNetEvidence) {
  const assigned = budgetKnownMinor(category.budgetedMinor);
  const spent = budgetKnownMinor(category.netSpentMinor);
  if (rule.enabled !== true || assigned === null || assigned < 0 || spent === null) return null;
  if (category.state !== (assigned === 0 ? 'zero' : 'budgeted')) return null;
  if (!Number.isSafeInteger(rule.threshold) || rule.threshold < 0) return null;
  return { assigned, spent };
}
export function knownBudgetObservation(rule: BudgetRuleEvidence, category: BudgetNetEvidence): number | null {
  const amounts = knownRuleAmounts(rule, category);
  if (!amounts) return null;
  const { assigned, spent } = amounts;
  if (rule.metric === 'remaining_minor') {
    return budgetKnownMinor(assigned - spent);
  }
  if (rule.metric === 'overspend_minor') {
    const overrun = spent > assigned ? spent - assigned : 0;
    return rule.threshold > 0 ? overrun : null;
  }
  if (rule.threshold < 1 || rule.threshold > 500) return null;
  if (rule.metric === 'percent_used') return verifiedBudgetRatio(category)?.rounded ?? null;
  if (rule.metric !== 'overspend_percent' || assigned <= 0 || spent < 0) return null;
  // A base consumption ratio outside the safe range can be null even when its smaller overrun ratio is safe.
  const baseRatio = safeRatio(assigned, spent);
  if (baseRatio ? !verifiedBudgetRatio(category) : category.netPercentUsed !== null) return null;
  return roundedRatio(assigned, Math.max(0, spent - assigned));
}

export function verifiedBudgetObservation(rule: BudgetRuleEvidence, category: BudgetNetEvidence): number | null {
  const observed = knownBudgetObservation(rule, category);
  if (observed === null) return null;
  const crossed = rule.metric === 'remaining_minor' ? observed <= rule.threshold : observed >= rule.threshold;
  return crossed ? observed : null;
}
