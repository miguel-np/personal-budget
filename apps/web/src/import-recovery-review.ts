import { isCivilDate } from './finance-format.js';
import type { ImportRecord, MovementAccount } from './movement-types.js';
import type { MovementTransaction } from './movement-data.js';

export interface RecoveryReviewScope {
  readonly accountId: string;
  readonly accountName: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly expectedMovementContext: string;
}

export function recoveryReviewScope(accountId: string, account: MovementAccount | undefined, records: readonly ImportRecord[], context: string): RecoveryReviewScope | null {
  if (!accountId || !records.length || !/^[a-f0-9]{64}$/u.test(context)) return null;
  let startDate = records[0]!.date;
  let endDate = startDate;
  for (const { date } of records) {
    if (!isCivilDate(date)) return null;
    if (date < startDate) startDate = date;
    if (date > endDate) endDate = date;
  }
  return { accountId, accountName: account?.name ?? 'Cuenta destino', startDate, endDate, expectedMovementContext: context };
}

export const RECOVERY_PAGE_SIZE = 20;
export function recoveryPeriodSupported(scope: RecoveryReviewScope): boolean {
  return (Date.parse(scope.endDate + 'T00:00:00Z') - Date.parse(scope.startDate + 'T00:00:00Z')) / 86_400_000 <= 366 * 5;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function optionalText(value: unknown): boolean {
  return value === undefined || value === null || typeof value === 'string';
}

function pageTotal(pagination: Record<string, unknown> | null, length: number, offset: number): number | null {
  if (!pagination || pagination.offset !== offset || pagination.limit !== RECOVERY_PAGE_SIZE ||
      pagination.sortBy !== 'date' || pagination.order !== 'desc' ||
      typeof pagination.total !== 'number' || !Number.isSafeInteger(pagination.total) ||
      pagination.total < 0 || pagination.total > 100_000 || offset > pagination.total ||
      length !== Math.min(RECOVERY_PAGE_SIZE, pagination.total - offset)) return null;
  return pagination.total;
}

function validRow(row: Record<string, unknown> | null, scope: RecoveryReviewScope): row is Record<string, unknown> & { id: string } {
  return !(!row || typeof row.id !== 'string' || !row.id.trim() ||
        row.account !== scope.accountId || !isCivilDate(row.date) ||
        row.date < scope.startDate || row.date > scope.endDate ||
        !Number.isSafeInteger(row.amount) ||
        !['payee_name', 'imported_payee', 'notes', 'currencyCode', 'currency_code', 'transfer_id'].every(key => optionalText(row[key])) ||
        (row.is_split_child !== undefined && typeof row.is_split_child !== 'boolean'));
}

export function parseRecoveryPage(value: unknown, scope: RecoveryReviewScope, offset: number): { rows: MovementTransaction[]; total: number } | null {
  const payload = object(value);
  const accountScope = object(payload?.accountScope);
  if (!Array.isArray(accountScope?.accountIds) || accountScope.accountIds.length !== 1 ||
      accountScope.accountIds[0] !== scope.accountId || !Array.isArray(payload?.data)) return null;
  const total = pageTotal(object(payload.pagination), payload.data.length, offset);
  if (total === null) return null;
  const ids = new Set<string>();
  const rows: MovementTransaction[] = [];
  for (const raw of payload.data as unknown[]) {
    const row = object(raw);
    if (!validRow(row, scope) || ids.has(row.id)) return null;
    ids.add(row.id);
    rows.push(row as unknown as MovementTransaction);
  }
  return { rows, total };
}
