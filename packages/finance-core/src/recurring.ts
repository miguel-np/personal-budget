import type { BudgetTransaction } from './domain.js';
import { validatePeriod } from './date-range.js';
import { normalizeCurrencyCode } from './currency.js';
import { normalizeTransactions } from './ledger.js';

export interface RecurringCandidateOptions {
  readonly startDate: string;
  readonly endDate: string;
  /** Minimum occurrences required to consider a payee recurrent. Default 3. */
  readonly minOccurrences?: number;
  /** Interval window in days that qualifies as a recurrent cadence. Default [20, 45]. */
  readonly intervalWindowDays?: readonly [number, number];
  /** Maximum amount deviation accepted before warning about variable amounts. Default 20%. */
  readonly maxAmountDeviationPercent?: number;
}

export interface RecurringCandidate {
  readonly payee: string;
  readonly accountId: string;
  readonly categoryId: string | null;
  readonly currencyCode: string | null;
  readonly payeeVariants: readonly string[];
  readonly occurrenceCount: number;
  readonly refundsExcluded: number;
  readonly firstDate: string;
  readonly lastDate: string;
  readonly dates: readonly string[];
  readonly meanAbsoluteAmountMinor: number;
  readonly minAbsoluteAmountMinor: number;
  readonly maxAbsoluteAmountMinor: number;
  readonly amountDeviationPercent: number;
  readonly estimatedIntervalDays: number | null;
  readonly estimatedFrequency: string | null;
  readonly intervalDeviationPercent: number | null;
  readonly cadenceChanged: boolean;
  readonly confidence: 'candidate_only';
  /** Deterministic explanation of the inferred signals; never a guarantee. */
  readonly signals: readonly string[];
  /** Known false-positive risks for this candidate. */
  readonly warnings: readonly string[];
}

interface CandidateAccumulator {
  readonly payee: string;
  readonly accountId: string;
  readonly categoryId: string | null;
  readonly currencyCode: string | null;
  readonly variants: Set<string>;
  occurrences: Array<{ date: string; amount: number }>;
  refunds: number;
}
interface CadenceMetrics {
  readonly estimatedIntervalDays: number | null;
  readonly intervalDeviationPercent: number | null;
  readonly cadenceChanged: boolean;
}
function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}
function normalizedPayee(value: string | null | undefined): string {
  return (value ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
    .toLocaleLowerCase('es')
    .replace(/[^\p{L}\p{N}.\s]/gu, ' ')
    .replace(/(?<![\p{L}\p{N}])\.|\.(?![\p{L}\p{N}])/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
export function recurringGroupKey(candidate: { readonly payee: string; readonly accountId: string; readonly categoryId: string | null; readonly currencyCode?: string | null | undefined }): string {
  return JSON.stringify([normalizedPayee(candidate.payee), candidate.accountId, candidate.categoryId, normalizeCurrencyCode(candidate.currencyCode)]);
}
function meanOf(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length;
}
function frequencyLabel(intervalDays: number): string | null {
  if (intervalDays <= 9) return 'semanal';
  if (intervalDays <= 18) return 'quincenal';
  if (intervalDays <= 36) return 'mensual';
  if (intervalDays <= 100) return 'trimestral';
  if (intervalDays <= 400) return 'anual';
  return null;
}
function validateRecurringOptions(options: RecurringCandidateOptions): {
  readonly minOccurrences: number; readonly windowStart: number; readonly windowEnd: number; readonly maxDeviation: number;
} {
  validatePeriod(options);
  const minOccurrences = options.minOccurrences ?? 3;
  if (!Number.isInteger(minOccurrences) || minOccurrences < 2) throw new RangeError('minOccurrences must be an integer of at least 2.');
  const [windowStart, windowEnd] = options.intervalWindowDays ?? [20, 45];
  if (!Number.isInteger(windowStart) || !Number.isInteger(windowEnd) || windowStart < 1 || windowEnd < windowStart) {
    throw new RangeError('intervalWindowDays must be an ordered pair of positive integers.');
  }
  const maxDeviation = options.maxAmountDeviationPercent ?? 20;
  if (!Number.isFinite(maxDeviation) || maxDeviation < 0) throw new RangeError('maxAmountDeviationPercent must be a non-negative number.');
  return { minOccurrences, windowStart, windowEnd, maxDeviation };
}
function collectRawPayees(transactions: readonly BudgetTransaction[]): Map<string, string> {
  const payees = new Map<string, string>();
  for (const transaction of transactions) {
    const raw = (transaction.payee_name ?? transaction.imported_payee ?? '').trim();
    if (raw) payees.set(transaction.id, raw);
    for (const child of transaction.subtransactions ?? []) {
      const childPayee = (child.payee_name ?? child.imported_payee ?? raw).trim();
      if (childPayee) payees.set(child.id, childPayee);
    }
  }
  return payees;
}
function collectCandidateGroups(
  entries: ReturnType<typeof normalizeTransactions>,
  rawPayees: ReadonlyMap<string, string>,
  options: RecurringCandidateOptions,
): Map<string, CandidateAccumulator> {
  const groups = new Map<string, CandidateAccumulator>();
  const normalizedLabels = new Map<string, string>();
  for (const entry of entries) {
    if (entry.isTransfer || !entry.payeeLabel || entry.date < options.startDate || entry.date > options.endDate) continue;
    let payee = normalizedLabels.get(entry.payeeLabel);
    if (payee === undefined) {
      payee = normalizedPayee(entry.payeeLabel);
      normalizedLabels.set(entry.payeeLabel, payee);
    }
    if (!payee) continue;
    const currencyCode = normalizeCurrencyCode(entry.currencyCode);
    const key = JSON.stringify([payee, entry.accountId, entry.categoryId, currencyCode]);
    const group = groups.get(key) ?? {
      payee, accountId: entry.accountId, categoryId: entry.categoryId, currencyCode,
      variants: new Set<string>(), occurrences: [], refunds: 0,
    };
    group.variants.add(rawPayees.get(entry.id) ?? entry.payeeLabel ?? payee);
    if (entry.amountMinor < 0) group.occurrences.push({ date: entry.date, amount: Math.abs(entry.amountMinor) });
    else if (entry.amountMinor > 0) group.refunds += 1;
    groups.set(key, group);
  }
  return groups;
}
function analyzeCadence(dates: readonly string[], dayByDate: Map<string, number>): CadenceMetrics {
  const gaps: number[] = [];
  let previousDay: number | undefined;
  for (const date of dates) {
    let day = dayByDate.get(date);
    if (day === undefined) {
      day = Date.parse(date + 'T00:00:00.000Z') / 86_400_000;
      dayByDate.set(date, day);
    }
    if (previousDay !== undefined) gaps.push(day - previousDay);
    previousDay = day;
  }
  let estimatedIntervalDays: number | null = null;
  if (gaps.length >= 2) {
    const average = meanOf(gaps);
    if (gaps.every((gap) => Math.abs(gap - average) <= average * 0.25)) estimatedIntervalDays = Math.round(average);
  }
  const intervalCenter = medianOf(gaps);
  const intervalDeviationPercent = intervalCenter === null || intervalCenter === 0 ? null
    : Math.round(Math.max(...gaps.map((gap) => Math.abs(gap - intervalCenter))) / intervalCenter * 10_000) / 100;
  const priorCenter = medianOf(gaps.slice(0, -1));
  const latestGap = gaps[gaps.length - 1];
  const cadenceChanged = gaps.length >= 3 && priorCenter !== null && priorCenter > 0 && latestGap !== undefined
    && Math.abs(latestGap - priorCenter) / priorCenter >= 0.35;
  return { estimatedIntervalDays, intervalDeviationPercent, cadenceChanged };
}
function buildCandidate(
  group: CandidateAccumulator,
  limits: ReturnType<typeof validateRecurringOptions>,
  dayByDate: Map<string, number>,
): RecurringCandidate | null {
  if (group.occurrences.length < limits.minOccurrences) return null;
  const sorted = [...group.occurrences].sort((left, right) => left.date.localeCompare(right.date));
  const amounts = sorted.map((item) => item.amount);
  const meanAmount = Math.round(meanOf(amounts));
  const minAmount = Math.min(...amounts);
  const maxAmount = Math.max(...amounts);
  const deviation = meanAmount > 0 ? Math.max(...amounts.map((amount) => Math.abs(amount - meanAmount))) / meanAmount * 100 : 0;
  const dates = [...new Set(sorted.map((item) => item.date))].sort();
  const cadence = analyzeCadence(dates, dayByDate);
  const interval = cadence.estimatedIntervalDays;
  if (interval !== null && (interval < limits.windowStart || interval > limits.windowEnd)) return null;

  const signals = [
    interval === null
      ? group.occurrences.length + ' cargos en fechas con intervalos irregulares; no se infiere una cadencia estable.'
      : group.occurrences.length + ' cargos con una cadencia ' + (frequencyLabel(interval) ?? 'inferida') + ' aproximada de ' + interval + ' días.',
    deviation <= limits.maxDeviation
      ? 'Importe estable en torno a ' + meanAmount + ' unidades monetarias menores.'
      : 'Importes variables entre ' + minAmount + ' y ' + maxAmount + ' unidades monetarias menores.',
  ];
  const warnings: string[] = [];
  if (group.refunds > 0) warnings.push('Se excluyeron ' + group.refunds + ' abono(s) positivos del mismo beneficiario; verifica que no sean reembolsos que alteren la recurrencia.');
  if (interval === null) warnings.push('Las fechas están desplazadas; el candidato puede corresponder a pagos puntuales agrupados por nombre similar.');
  if (deviation > limits.maxDeviation) warnings.push('La variación de importes puede indicar facturas variables o falsos positivos; revisa antes de confirmar.');
  if (cadence.cadenceChanged) warnings.push('El intervalo más reciente difiere al menos un 35 % de la mediana anterior; puede haber cambiado la frecuencia o faltar movimientos en el historial.');
  warnings.push('Los beneficiarios con nombres similares se agrupan por texto normalizado; pueden aparecer como candidatos separados y requerir revisión.');
  warnings.push('La agrupación está limitada al mismo beneficiario normalizado, cuenta, categoría y divisa; verifica variantes y cambios de clasificación.');
  return {
    payee: group.payee, accountId: group.accountId, categoryId: group.categoryId, currencyCode: group.currencyCode,
    payeeVariants: [...group.variants],
    occurrenceCount: group.occurrences.length, refundsExcluded: group.refunds,
    firstDate: sorted[0]!.date, lastDate: sorted[sorted.length - 1]!.date, dates: dates.slice(-12),
    meanAbsoluteAmountMinor: meanAmount, minAbsoluteAmountMinor: minAmount, maxAbsoluteAmountMinor: maxAmount,
    amountDeviationPercent: Math.round(deviation * 100) / 100,
    estimatedIntervalDays: interval, estimatedFrequency: interval === null ? null : frequencyLabel(interval),
    intervalDeviationPercent: cadence.intervalDeviationPercent, cadenceChanged: cadence.cadenceChanged,
    confidence: 'candidate_only', signals, warnings,
  };
}
function compareCandidates(left: RecurringCandidate, right: RecurringCandidate): number {
  return (left.currencyCode ?? '').localeCompare(right.currencyCode ?? '')
    || right.occurrenceCount - left.occurrenceCount
    || right.meanAbsoluteAmountMinor - left.meanAbsoluteAmountMinor
    || left.payee.localeCompare(right.payee, 'es')
    || left.accountId.localeCompare(right.accountId)
    || (left.categoryId ?? '').localeCompare(right.categoryId ?? '');
}
/**
 * Detects recurring-expense candidates from local history using deterministic
 * signals: beneficiary, occurrence count, date gaps and amount similarity.
 * Results are candidates with explanations, never guarantees.
 */
export function detectRecurringCandidates(
  transactions: readonly BudgetTransaction[],
  options: RecurringCandidateOptions,
): readonly RecurringCandidate[] {
  const limits = validateRecurringOptions(options);
  const rawPayees = collectRawPayees(transactions);
  const groups = collectCandidateGroups(normalizeTransactions(transactions), rawPayees, options);
  const candidates: RecurringCandidate[] = [];
  const dayByDate = new Map<string, number>();
  for (const group of groups.values()) {
    const candidate = buildCandidate(group, limits, dayByDate);
    if (candidate) candidates.push(candidate);
  }
  return candidates.sort(compareCandidates);
}

/** Median helper exposed for deterministic, testable aggregation elsewhere in finance-core. */
export function stableMedian(values: readonly number[]): number | null {
  return medianOf(values);
}
