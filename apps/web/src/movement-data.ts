import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import type { ConfirmFunction } from './movement-confirmations.js';
export type SortKey = 'date' | 'amount' | 'description';
export interface MovementTransaction {
  id: string;
  account: string;
  date: string;
  amount: number;
  currencyCode?: string | null;
  currency_code?: string | null;
  displayCurrency?: string;
  displayAmountMinor?: number | null;
  category?: string | null;
  transfer_id?: string | null;
  payee_id?: string | null;
  payee_name?: string | null;
  imported_payee?: string | null;
  notes?: string | null;
  cleared?: boolean;
  is_parent?: boolean;
  is_child?: boolean;
  is_split_child?: boolean;
  parent_id?: string | null;
  parent_transaction_id?: string;
  is_split_editable?: boolean;
  subtransactions?: readonly MovementTransaction[];
  conversion?: { warning?: string; rate?: string | null; effectiveDate?: string | null; source?: string | null };
}
interface MovementAccount {
  id: string;
  name: string;
  closed: boolean;
}
interface MovementCategory {
  id: string;
  name: string;
  isIncome: boolean;
}
export interface MovementManagerProps {
  movementBudget?: MovementBudgetSnapshot | null;
  transactions: readonly MovementTransaction[];
  total: number;
  accounts: readonly MovementAccount[];
  categories: readonly MovementCategory[];
  currency: string;
  locale: 'es-ES' | 'en-GB';
  startDate: string;
  endDate: string;
  accountFilter: string;
  categoryFilter: string;
  searchText: string;
  uncategorizedOnly: boolean;
  sortKey: SortKey;
  sortAscending: boolean;
  filterKey: string;
  accountScopeLabel: string;
  onSort: (key: SortKey) => void;
  onUpdated: (notice: string, refresh?: boolean) => void;
  confirm: ConfirmFunction;
}
interface ApiResult<T> {
  data?: T;
  error?: { code?: string; message?: string };
  pagination?: { total: number; limit: number; offset: number };
}
export function transactionDescription(transaction: MovementTransaction): string {
  return (
    transaction.imported_payee?.trim() ||
    transaction.payee_name?.trim() ||
    transaction.notes?.trim() ||
    'Movimiento sin concepto'
  );
}
export async function requestJson<T>(
  url: string,
  init?: RequestInit,
): Promise<{ response: Response; payload: ApiResult<T> }> {
  const response = await fetch(url, { ...init, headers: { Accept: 'application/json', ...(init?.headers ?? {}) } });
  const payload = (await response.json().catch(() => ({}))) as ApiResult<T>;
  return { response, payload };
}

export function canEdit(transaction: MovementTransaction): boolean {
  if (transaction.transfer_id) return true;
  if (transaction.is_split_child) return Boolean(transaction.is_split_editable && transaction.parent_transaction_id);
  return !transaction.is_parent && !transaction.is_child && !transaction.parent_id && !transaction.subtransactions?.length;
}
export function canBulkCategorize(transaction: MovementTransaction): boolean {
  return canEdit(transaction) && !transaction.transfer_id && !transaction.is_split_child && transaction.amount < 0;
}
