import type { BudgetCategory, LedgerEntry } from './domain.js';
import type { FindingPriority, FindingTransactionReference } from './intelligence.js';

export function relatedTransactionLimitations(count: number, limit: number): string[] {
  return count > limit ? ['Se muestran como máximo ' + limit + ' operaciones coincidentes.'] : [];
}

export type Flow = 'expense' | 'income' | 'refund' | null;
export interface EntrySignal {
  readonly entry: LedgerEntry;
  readonly payee: string;
  readonly amountMinor: number;
  readonly flow: Flow;
}
export function relatedTransaction(
  signal: EntrySignal,
  categories: ReadonlyMap<string, BudgetCategory>,
  currencyCode: string,
): FindingTransactionReference {
  const entry = signal.entry;
  return {
    transactionId: entry.id,
    accountId: entry.accountId,
    date: entry.date,
    amountMinor: entry.amountMinor,
    currencyCode,
    payeeLabel: entry.payeeLabel?.trim() || signal.payee,
    categoryName: entry.categoryId ? categories.get(entry.categoryId)?.name ?? null : null,
  };
}
export function addDays(date: string, delta: number): string {
  const result = new Date(date + 'T00:00:00.000Z');
  result.setUTCDate(result.getUTCDate() + delta);
  return result.toISOString().slice(0, 10);
}
export function addSafe(current: number, value: number, label: string): number {
  const result = current + value;
  if (!Number.isSafeInteger(result)) throw new RangeError(label + ' exceeds the safe integer range.');
  return result;
}
export function priorityFor(impact: number | null, percent: number): { priority: FindingPriority; reason: string } {
  if (impact !== null && (impact >= 100_000 || (impact >= 25_000 && Math.abs(percent) >= 50))) {
    return { priority: 'high', reason: 'Impacto ≥ 100000 unidades menores, o ≥ 25000 con variación relativa ≥ 50 % (regla de anomalías v1).' };
  }
  if ((impact !== null && impact >= 25_000) || Math.abs(percent) >= 30) {
    return { priority: 'medium', reason: 'Impacto ≥ 25000 unidades menores o variación relativa ≥ 30 % (regla de anomalías v1).' };
  }
  return { priority: 'low', reason: 'La desviación supera la regla de detección, sin alcanzar un umbral de prioridad superior.' };
}
