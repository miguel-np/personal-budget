import type { BudgetAccount, BudgetCategory, BudgetTransaction } from './domain.js';
import { normalizeCurrencyCode } from './currency.js';
import { validatePeriod } from './date-range.js';
import { normalizeTransactions } from './ledger.js';
import { detectRecurringCandidates, recurringGroupKey } from './recurring.js';

export interface SmallExpenseAnalysisOptions {
  readonly startDate: string; readonly endDate: string; readonly thresholdMajor?: number;
  readonly maximumTransactions?: number; readonly maximumGroups?: number;
}
export interface SmallExpenseTrendBucket {
  readonly period: string; readonly occurrenceCount: number; readonly grossAmountMinor: number;
  readonly refundAmountMinor: number; readonly netObservedAmountMinor: number;
}
export interface SmallExpenseRecurrence {
  readonly occurrenceCount: number; readonly estimatedIntervalDays: number | null; readonly estimatedFrequency: string | null;
  readonly meanChargeMinor: number; readonly amountDeviationPercent: number; readonly intervalDeviationPercent: number | null;
  readonly cadenceChanged: boolean; readonly annualizedEstimateMinor: number | null;
  readonly annualizationRule: 'mean-charge-times-365-divided-by-estimated-interval-days' | null;
  readonly reviewSuggested: boolean; readonly confidence: 'candidate_only'; readonly warnings: readonly string[];
}
export interface SmallExpenseGroup {
  readonly payeeLabel: string; readonly payeeVariants: readonly string[]; readonly accountId: string; readonly accountName: string;
  readonly categoryId: string | null; readonly categoryName: string; readonly currencyCode: string; readonly thresholdMinor: number;
  readonly occurrenceCount: number; readonly grossAmountMinor: number; readonly refundCount: number;
  readonly refundAmountMinor: number; readonly netObservedAmountMinor: number; readonly meanChargeMinor: number;
  readonly minChargeMinor: number; readonly maxChargeMinor: number; readonly firstDate: string; readonly lastDate: string;
  readonly weeklyEvolution: readonly SmallExpenseTrendBucket[]; readonly monthlyEvolution: readonly SmallExpenseTrendBucket[];
  readonly annualEvolution: readonly SmallExpenseTrendBucket[]; readonly recurrence: SmallExpenseRecurrence | null;
  readonly sourceTransactionIds: readonly string[]; readonly sourceTransactionCount: number;
  readonly sourceTransactionIdsTruncated: boolean; readonly warnings: readonly string[];
}
export interface SmallExpenseAnalysisResult {
  readonly period: { readonly startDate: string; readonly endDate: string }; readonly thresholdMajor: number;
  readonly totalSourceTransactions: number; readonly totalSmallExpenseGroups: number; readonly returnedGroups: number;
  readonly truncatedGroupCount: number; readonly groups: readonly SmallExpenseGroup[];
  readonly excluded: { readonly transfers: number; readonly income: number; readonly unknownCurrency: number; readonly aboveThreshold: number; readonly zeroAmount: number; readonly openingBalances?: number; };
  readonly limitations: readonly string[];
}
export class SmallExpenseAnalysisTooBroadError extends Error {
  public constructor() { super('Small-expense analysis exceeded its bounded source-transaction budget.'); this.name = 'SmallExpenseAnalysisTooBroadError'; }
}
interface Movement { readonly date: string; readonly amountMinor: number; readonly id: string; }
interface GroupAccumulator {
  readonly payeeLabel: string; readonly accountId: string; readonly categoryId: string | null; readonly currencyCode: string;
  readonly thresholdMinor: number; readonly charges: Movement[]; readonly refunds: Movement[]; readonly payeeVariants: Set<string>;
}
interface TrendAccumulator { occurrenceCount: number; grossAmountMinor: number; refundCount: number; refundAmountMinor: number; }
function safeAdd(current: number, value: number, label: string): number {
  const result = current + value; if (!Number.isSafeInteger(result)) throw new RangeError(label + ' exceeds the safe integer range.'); return result;
}
function normalizedPayee(value: string | null | undefined): string {
  const normalized = (value ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
    .toLocaleLowerCase('es').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return normalized || '(sin beneficiario)';
}
function currencyDigits(code: string): number | null {
  try {
    const digits = new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
    return Number.isInteger(digits) && digits >= 0 && digits <= 4 ? digits : null;
  } catch { return null; }
}
function amountThreshold(major: number, code: string): number | null {
  const digits = currencyDigits(code); if (digits === null) return null;
  const amount = Math.round(major * (10 ** digits)); return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}
function weekStart(date: string): string {
  const value = new Date(date + 'T00:00:00.000Z'); const day = value.getUTCDay();
  value.setUTCDate(value.getUTCDate() - ((day + 6) % 7)); return value.toISOString().slice(0, 10);
}
function addTrend(map: Map<string, TrendAccumulator>, period: string, item: Movement, refund: boolean): void {
  const current = map.get(period) ?? { occurrenceCount: 0, grossAmountMinor: 0, refundCount: 0, refundAmountMinor: 0 };
  if (refund) { current.refundCount = safeAdd(current.refundCount, 1, 'Refund count'); current.refundAmountMinor = safeAdd(current.refundAmountMinor, item.amountMinor, 'Refund sum'); }
  else { current.occurrenceCount = safeAdd(current.occurrenceCount, 1, 'Expense count'); current.grossAmountMinor = safeAdd(current.grossAmountMinor, item.amountMinor, 'Expense sum'); }
  map.set(period, current);
}
function trends(map: ReadonlyMap<string, TrendAccumulator>): SmallExpenseTrendBucket[] {
  return [...map.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([period, value]) => ({
    period, occurrenceCount: value.occurrenceCount, grossAmountMinor: value.grossAmountMinor,
    refundAmountMinor: value.refundAmountMinor,
    netObservedAmountMinor: safeAdd(value.grossAmountMinor, -value.refundAmountMinor, 'Net expense'),
  }));
}

interface SmallExpenseInputs {
  readonly groups: Map<string, GroupAccumulator>;
  readonly excluded: ExcludedCounts;
  readonly recurringInput: BudgetTransaction[];
}
function collectRawPayees(transactions: readonly BudgetTransaction[]): Map<string, string> {
  const rawPayees = new Map<string, string>();
  for (const transaction of transactions) {
    const payee = (transaction.payee_name ?? transaction.imported_payee ?? '').trim();
    if (payee) rawPayees.set(transaction.id, payee);
    for (const child of transaction.subtransactions ?? []) {
      const childPayee = (child.payee_name ?? child.imported_payee ?? payee).trim();
      if (childPayee) rawPayees.set(child.id, childPayee);
    }
  }
  return rawPayees;
}
type ExcludedCounts = { transfers: number; income: number; unknownCurrency: number; aboveThreshold: number; zeroAmount: number; openingBalances?: number };
interface PreparedSmallExpenseEntry {
  readonly category: BudgetCategory | undefined;
  readonly currencyCode: string;
  readonly thresholdMinor: number;
  readonly payeeLabel: string;
  readonly key: string;
}
function prepareSmallExpenseEntry(
  entry: ReturnType<typeof normalizeTransactions>[number],
  categories: ReadonlyMap<string, BudgetCategory>,
  options: SmallExpenseAnalysisOptions,
  excluded: ExcludedCounts,
): PreparedSmallExpenseEntry | null {
  if (entry.date < options.startDate || entry.date > options.endDate) return null;
  if (entry.isTransfer) { excluded.transfers = safeAdd(excluded.transfers, 1, 'Transfer count'); return null; }
  const category = entry.categoryId ? categories.get(entry.categoryId) : undefined;
  if (category?.isIncome) { excluded.income = safeAdd(excluded.income, 1, 'Income count'); return null; }
  if (entry.amountMinor === 0) { excluded.zeroAmount = safeAdd(excluded.zeroAmount, 1, 'Zero amount count'); return null; }
  const currencyCode = normalizeCurrencyCode(entry.currencyCode);
  if (!currencyCode || currencyCode === 'XXX') { excluded.unknownCurrency = safeAdd(excluded.unknownCurrency, 1, 'Unknown currency count'); return null; }
  const thresholdMinor = amountThreshold(options.thresholdMajor ?? 5, currencyCode);
  if (thresholdMinor === null) { excluded.unknownCurrency = safeAdd(excluded.unknownCurrency, 1, 'Unsupported currency count'); return null; }
  const payeeLabel = normalizedPayee(entry.payeeLabel);
  return {
    category, currencyCode, thresholdMinor, payeeLabel,
    key: recurringGroupKey({ payee: payeeLabel, accountId: entry.accountId, categoryId: entry.categoryId, currencyCode }),
  };
}
function addSmallExpenseCharge(
  entry: ReturnType<typeof normalizeTransactions>[number],
  prepared: PreparedSmallExpenseEntry,
  groups: Map<string, GroupAccumulator>,
  rawPayees: ReadonlyMap<string, string>,
  recurringInput: BudgetTransaction[],
  excluded: ExcludedCounts,
): void {
  const amountMinor = Math.abs(entry.amountMinor);
  if (!Number.isSafeInteger(amountMinor)) throw new RangeError('Expense amount exceeds safe integer range.');
  if (amountMinor > prepared.thresholdMinor) {
    excluded.aboveThreshold = safeAdd(excluded.aboveThreshold, 1, 'Above threshold count');
    return;
  }
  const group = groups.get(prepared.key) ?? {
    payeeLabel: prepared.payeeLabel, accountId: entry.accountId, categoryId: entry.categoryId,
    currencyCode: prepared.currencyCode, thresholdMinor: prepared.thresholdMinor,
    charges: [], refunds: [], payeeVariants: new Set<string>(),
  };
  group.charges.push({ date: entry.date, amountMinor, id: entry.id });
  const variant = rawPayees.get(entry.id);
  if (variant) group.payeeVariants.add(variant);
  groups.set(prepared.key, group);
  recurringInput.push({
    id: entry.id, account: entry.accountId, date: entry.date, amount: entry.amountMinor,
    category: entry.categoryId, transfer_id: entry.transferId, currencyCode: prepared.currencyCode,
    payee_name: entry.payeeLabel ?? null,
  });
}
function addSmallExpenseRefund(
  entry: ReturnType<typeof normalizeTransactions>[number],
  prepared: PreparedSmallExpenseEntry,
  refundCandidates: Map<string, Movement[]>,
): void {
  if (entry.amountMinor <= 0 || !prepared.category) return;
  const pending = refundCandidates.get(prepared.key) ?? [];
  pending.push({ date: entry.date, amountMinor: entry.amountMinor, id: entry.id });
  refundCandidates.set(prepared.key, pending);
}
function collectSmallExpenseInputs(
  transactions: readonly BudgetTransaction[],
  categories: ReadonlyMap<string, BudgetCategory>,
  options: SmallExpenseAnalysisOptions,
  maximumTransactions: number,
): SmallExpenseInputs {
  const entries = normalizeTransactions(transactions, { includeOpeningBalances: true });
  if (entries.length > maximumTransactions) throw new SmallExpenseAnalysisTooBroadError();
  const excluded: ExcludedCounts = { transfers: 0, income: 0, unknownCurrency: 0, aboveThreshold: 0, zeroAmount: 0 };
  const groups = new Map<string, GroupAccumulator>();
  const refundCandidates = new Map<string, Movement[]>();
  const recurringInput: BudgetTransaction[] = [];
  const rawPayees = collectRawPayees(transactions);
  for (const entry of entries) {
    if (entry.isOpeningBalance) {
      if (entry.date >= options.startDate && entry.date <= options.endDate) excluded.openingBalances = safeAdd(excluded.openingBalances ?? 0, 1, 'Opening balance count');
      continue;
    }
    const prepared = prepareSmallExpenseEntry(entry, categories, options, excluded);
    if (!prepared) continue;
    if (entry.amountMinor < 0) addSmallExpenseCharge(entry, prepared, groups, rawPayees, recurringInput, excluded);
    else addSmallExpenseRefund(entry, prepared, refundCandidates);
  }
  attachRefunds(groups, refundCandidates, rawPayees);
  return { groups, excluded, recurringInput };
}
function attachRefunds(
  groups: Map<string, GroupAccumulator>,
  refundCandidates: ReadonlyMap<string, readonly Movement[]>,
  rawPayees: ReadonlyMap<string, string>,
): void {
  for (const [key, items] of refundCandidates) {
    const group = groups.get(key);
    if (!group) continue;
    group.refunds.push(...items);
    for (const item of items) {
      const variant = rawPayees.get(item.id);
      if (variant) group.payeeVariants.add(variant);
    }
  }
}
function buildTrendBuckets(group: GroupAccumulator): {
  readonly weekly: SmallExpenseTrendBucket[];
  readonly monthly: SmallExpenseTrendBucket[];
  readonly annual: SmallExpenseTrendBucket[];
} {
  const weekly = new Map<string, TrendAccumulator>();
  const monthly = new Map<string, TrendAccumulator>();
  const yearly = new Map<string, TrendAccumulator>();
  for (const item of group.charges) {
    addTrend(weekly, weekStart(item.date), item, false);
    addTrend(monthly, item.date.slice(0, 7), item, false);
    addTrend(yearly, item.date.slice(0, 4), item, false);
  }
  for (const item of group.refunds) {
    addTrend(weekly, weekStart(item.date), item, true);
    addTrend(monthly, item.date.slice(0, 7), item, true);
    addTrend(yearly, item.date.slice(0, 4), item, true);
  }
  return { weekly: trends(weekly), monthly: trends(monthly), annual: trends(yearly) };
}
function buildSmallExpenseRecurrence(
  candidate: ReturnType<typeof detectRecurringCandidates>[number] | undefined,
  options: SmallExpenseAnalysisOptions,
): SmallExpenseRecurrence | null {
  if (!candidate) return null;
  const stableInterval = candidate.estimatedIntervalDays !== null
    && candidate.estimatedIntervalDays >= 5 && candidate.occurrenceCount >= 3 && !candidate.cadenceChanged;
  const stableAmount = candidate.amountDeviationPercent <= 20;
  const annualized = stableInterval && stableAmount
    ? Math.round(candidate.meanAbsoluteAmountMinor * 365 / candidate.estimatedIntervalDays!)
    : null;
  if (annualized !== null && !Number.isSafeInteger(annualized)) throw new RangeError('Annualized estimate exceeds safe integer range.');
  const elapsedDays = candidate.estimatedIntervalDays === null ? 0
    : Math.floor((Date.parse(options.endDate + 'T00:00:00.000Z') - Date.parse(candidate.lastDate + 'T00:00:00.000Z')) / 86_400_000);
  return {
    occurrenceCount: candidate.occurrenceCount, estimatedIntervalDays: candidate.estimatedIntervalDays,
    estimatedFrequency: candidate.estimatedFrequency, meanChargeMinor: candidate.meanAbsoluteAmountMinor,
    amountDeviationPercent: candidate.amountDeviationPercent, intervalDeviationPercent: candidate.intervalDeviationPercent,
    cadenceChanged: candidate.cadenceChanged, annualizedEstimateMinor: annualized,
    annualizationRule: annualized === null ? null : 'mean-charge-times-365-divided-by-estimated-interval-days',
    reviewSuggested: candidate.cadenceChanged || (candidate.estimatedIntervalDays !== null && elapsedDays >= candidate.estimatedIntervalDays * 1.5),
    confidence: 'candidate_only', warnings: candidate.warnings,
  };
}
function buildSmallExpenseGroup(
  group: GroupAccumulator,
  candidate: ReturnType<typeof detectRecurringCandidates>[number] | undefined,
  accounts: ReadonlyMap<string, Pick<BudgetAccount, 'id' | 'name'>>,
  categories: ReadonlyMap<string, BudgetCategory>,
  options: SmallExpenseAnalysisOptions,
): SmallExpenseGroup {
  let gross = 0;
  let refunds = 0;
  for (const item of group.charges) gross = safeAdd(gross, item.amountMinor, 'Gross expense sum');
  for (const item of group.refunds) refunds = safeAdd(refunds, item.amountMinor, 'Refund sum');
  const net = safeAdd(gross, -refunds, 'Net expense sum');
  const account = accounts.get(group.accountId);
  const category = group.categoryId ? categories.get(group.categoryId) : undefined;
  const trend = buildTrendBuckets(group);
  const recurrence = buildSmallExpenseRecurrence(candidate, options);
  const warnings = [...(recurrence?.warnings ?? [])];
  if (group.refunds.length) warnings.push('Los abonos positivos del mismo beneficiario, cuenta, categoría y divisa se presentan como posibles reembolsos; revisa el movimiento original.');
  if (recurrence?.cadenceChanged) warnings.push('La cadencia observada ha cambiado; no se anualiza hasta revisar el patrón.');
  if (recurrence && recurrence.annualizedEstimateMinor === null) warnings.push('No se muestra coste anual estimado porque la cadencia o la variación de importes no ofrece evidencia suficiente.');
  if (!account?.name) warnings.push('No se ha podido resolver el nombre de la cuenta en el ámbito actual.');
  const ids = [...new Set([...group.charges, ...group.refunds].map((item) => item.id))].sort();
  const firstDate = group.charges.reduce((left, right) => left.date < right.date ? left : right, group.charges[0]!).date;
  const lastDate = group.charges.reduce((left, right) => left.date > right.date ? left : right, group.charges[0]!).date;
  return {
    payeeLabel: group.payeeLabel,
    payeeVariants: [...group.payeeVariants].sort((a,b) => a.localeCompare(b,'es')).slice(0,10),
    accountId: group.accountId, accountName: account?.name ?? 'Cuenta no disponible',
    categoryId: group.categoryId, categoryName: category?.name ?? (group.categoryId ? 'Categoría no disponible' : 'Sin categoría'),
    currencyCode: group.currencyCode, thresholdMinor: group.thresholdMinor, occurrenceCount: group.charges.length,
    grossAmountMinor: gross, refundCount: group.refunds.length, refundAmountMinor: refunds,
    netObservedAmountMinor: net, meanChargeMinor: Math.round(gross / group.charges.length),
    minChargeMinor: group.charges.reduce((value,item) => Math.min(value,item.amountMinor), Number.MAX_SAFE_INTEGER),
    maxChargeMinor: group.charges.reduce((value,item) => Math.max(value,item.amountMinor), 0),
    firstDate, lastDate, weeklyEvolution: trend.weekly, monthlyEvolution: trend.monthly, annualEvolution: trend.annual,
    recurrence, sourceTransactionIds: ids.slice(0,25), sourceTransactionCount: ids.length,
    sourceTransactionIdsTruncated: ids.length > 25, warnings,
  };
}
function compareSmallExpenseGroups(left: SmallExpenseGroup, right: SmallExpenseGroup): number {
  return left.currencyCode.localeCompare(right.currencyCode)
    || right.grossAmountMinor - left.grossAmountMinor
    || right.occurrenceCount - left.occurrenceCount
    || left.payeeLabel.localeCompare(right.payeeLabel,'es')
    || left.accountId.localeCompare(right.accountId)
    || (left.categoryId ?? '').localeCompare(right.categoryId ?? '');
}
/** Deterministic read-only analysis of low-value expenses, partitioned by account/category/currency. */
export function analyzeSmallExpenses(
  transactions: readonly BudgetTransaction[],
  accounts: readonly Pick<BudgetAccount, 'id' | 'name'>[],
  categories: readonly BudgetCategory[],
  options: SmallExpenseAnalysisOptions,
): SmallExpenseAnalysisResult {
  validatePeriod(options);
  const thresholdMajor = options.thresholdMajor ?? 5;
  if (!Number.isFinite(thresholdMajor) || thresholdMajor <= 0 || thresholdMajor > 1_000) {
    throw new RangeError('thresholdMajor must be greater than 0 and no greater than 1000.');
  }
  const maximumTransactions = options.maximumTransactions ?? 100_000;
  if (!Number.isSafeInteger(maximumTransactions) || maximumTransactions < 1 || transactions.length > maximumTransactions) {
    throw new SmallExpenseAnalysisTooBroadError();
  }
  const maximumGroups = options.maximumGroups ?? 50;
  if (!Number.isSafeInteger(maximumGroups) || maximumGroups < 1 || maximumGroups > 200) {
    throw new RangeError('maximumGroups must be an integer from 1 to 200.');
  }
  const accountById = new Map(accounts.map((item) => [item.id, item]));
  const categoryById = new Map(categories.map((item) => [item.id, item]));
  const inputs = collectSmallExpenseInputs(transactions, categoryById, { ...options, thresholdMajor }, maximumTransactions);
  const candidates = detectRecurringCandidates(inputs.recurringInput, {
    startDate: options.startDate, endDate: options.endDate, minOccurrences: 3, intervalWindowDays: [5, 400],
  });
  const candidateByKey = new Map(candidates.map((item) => [recurringGroupKey(item), item]));
  const output = [...inputs.groups.entries()].map(([key, group]) =>
    buildSmallExpenseGroup(group, candidateByKey.get(key), accountById, categoryById, options));
  output.sort(compareSmallExpenseGroups);
  return {
    period: { startDate: options.startDate, endDate: options.endDate }, thresholdMajor,
    totalSourceTransactions: transactions.length, totalSmallExpenseGroups: output.length,
    returnedGroups: Math.min(output.length, maximumGroups), truncatedGroupCount: Math.max(0, output.length-maximumGroups),
    groups: output.slice(0, maximumGroups), excluded: inputs.excluded,
    limitations: [
      'El gasto observado y los candidatos estadísticos se presentan por separado; la anualización es una estimación condicional, no un gasto realizado ni una predicción.',
      'Los datos disponibles no incluyen una marca de anulación independiente. El cálculo solo utiliza los movimientos registrados.',
      'Los abonos positivos del mismo beneficiario, cuenta, categoría y divisa pueden corresponder a compras anteriores al periodo y requieren revisión.',
      'Las divisas desconocidas quedan fuera del análisis y las distintas divisas nunca se suman entre sí.',
      ...(inputs.excluded.openingBalances ? ['Los saldos iniciales se excluyen del análisis de gastos pequeños.'] : []),
    ],
  };
}
