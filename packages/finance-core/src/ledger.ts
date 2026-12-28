import type { BudgetTransaction, LedgerEntry } from './domain.js';
import { isIsoDate } from './date-range.js';

export class InvalidTransactionError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'InvalidTransactionError';
  }
}

function assertNonEmpty(value: string, field: string): void {
  if (value.trim().length === 0) throw new InvalidTransactionError(field + ' must not be empty.');
}

function resolveCategory(
  transaction: BudgetTransaction,
  inherited?: { readonly category?: string | null },
): string | null {
  return transaction.category !== undefined ? transaction.category : inherited?.category ?? null;
}

function currencyField(
  transaction: BudgetTransaction,
  inherited?: { readonly currencyCode?: string | null },
): { readonly currencyCode?: string | null } {
  if (transaction.currencyCode !== undefined) return { currencyCode: transaction.currencyCode };
  if (transaction.currency_code !== undefined) return { currencyCode: transaction.currency_code };
  return inherited?.currencyCode === undefined ? {} : { currencyCode: inherited.currencyCode };
}
function clearedField(
  transaction: BudgetTransaction,
  inherited?: { readonly cleared?: boolean },
): { readonly cleared?: boolean } {
  if (transaction.cleared !== undefined) return { cleared: transaction.cleared };
  return inherited?.cleared === undefined ? {} : { cleared: inherited.cleared };
}
function resolvePayeeLabel(
  transaction: BudgetTransaction,
  labels: Map<string, string>,
  inherited?: { readonly payee_name?: string | null; readonly imported_payee?: string | null },
): string | null {
  const raw = transaction.payee_name ?? transaction.imported_payee ?? inherited?.payee_name ?? inherited?.imported_payee ?? '';
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let label = labels.get(trimmed);
  if (label === undefined) {
    label = trimmed.toLocaleLowerCase('es').replace(/\s+/g, ' ');
    labels.set(trimmed, label);
  }
  return label;
}

function toEntry(
  transaction: BudgetTransaction,
  labels: Map<string, string>,
  inherited?: { readonly account?: string; readonly date?: string; readonly transfer_id?: string | null; readonly currencyCode?: string | null; readonly category?: string | null; readonly payee_name?: string | null; readonly imported_payee?: string | null; readonly transactionGroupId?: string; readonly isSplitLine?: boolean; readonly cleared?: boolean; readonly isOpeningBalance?: boolean },
): LedgerEntry {
  const accountId = transaction.account || inherited?.account;
  const date = transaction.date || inherited?.date;
  const transferId = transaction.transfer_id ?? inherited?.transfer_id ?? null;

  if (!accountId) throw new InvalidTransactionError('Transaction account is missing.');
  if (!date || !isIsoDate(date)) throw new InvalidTransactionError('Transaction date must use YYYY-MM-DD.');
  assertNonEmpty(transaction.id, 'Transaction id');
  if (!Number.isSafeInteger(transaction.amount)) {
    throw new InvalidTransactionError('Transaction amount must be a safe integer in minor units.');
  }

  const payeeLabel = resolvePayeeLabel(transaction, labels, inherited);

  return {
    id: transaction.id,
    accountId,
    date,
    ...currencyField(transaction, inherited),
    amountMinor: transaction.amount,
    categoryId: resolveCategory(transaction, inherited),
    transferId,
    isTransfer: Boolean(transferId),
    ...(transaction.starting_balance_flag === true || inherited?.isOpeningBalance ? { isOpeningBalance: true } : {}),
    ...clearedField(transaction, inherited),
    payeeLabel,
    transactionGroupId: inherited?.transactionGroupId ?? transaction.id,
    isSplitLine: inherited?.isSplitLine ?? false,
  };
}

function excludedOpeningBalance(transaction: BudgetTransaction, includeOpeningBalances?: boolean): boolean {
  return transaction.starting_balance_flag === true && !includeOpeningBalances;
}

/** Flatten activity entries, excluding explicit Actual opening stock by default.
 * Include opening balances only when reporting their exclusion count, never for income/expense totals.
 */
export function normalizeTransactions(transactions: readonly BudgetTransaction[], options: { readonly includeOpeningBalances?: boolean } = {}): readonly LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  const labels = new Map<string, string>();
  for (const transaction of transactions) {
    if (transaction.is_child === true || transaction.parent_id) continue;
    const openingBalance = transaction.starting_balance_flag === true;
    if (excludedOpeningBalance(transaction, options.includeOpeningBalances)) continue;

    if (transaction.subtransactions && transaction.subtransactions.length > 0) {
      for (const [index, child] of transaction.subtransactions.entries()) {
        if (excludedOpeningBalance(child, options.includeOpeningBalances)) continue;
        entries.push(toEntry(
          { ...child, id: child.id || transaction.id + ':split:' + index },
          labels,
          {
            account: transaction.account,
            date: transaction.date,
            ...(transaction.transfer_id === undefined ? {} : { transfer_id: transaction.transfer_id }),
            ...(transaction.currencyCode !== undefined ? { currencyCode: transaction.currencyCode } : transaction.currency_code !== undefined ? { currencyCode: transaction.currency_code } : {}),
            ...(transaction.category === undefined ? {} : { category: transaction.category }),
            ...(transaction.payee_name === undefined ? {} : { payee_name: transaction.payee_name }),
            ...(transaction.imported_payee === undefined ? {} : { imported_payee: transaction.imported_payee }),
            transactionGroupId: transaction.id,
            isSplitLine: true,
            ...(openingBalance ? { isOpeningBalance: true } : {}),
            ...(transaction.cleared === undefined ? {} : { cleared: transaction.cleared }),
          },
        ));
      }
      continue;
    }

    entries.push(toEntry(transaction, labels));
  }
  return entries;
}
