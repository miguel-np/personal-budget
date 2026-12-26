import { parseLedgerAmount } from './ledger-amount.js';
import { currentDate } from './app-period.js';
import { isCivilDate } from './finance-format.js';
import { readMovementBudgetSnapshot, sameMovementBudgetSnapshot, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import type { Account } from './AccountLedgerRow.js';

export interface CreationDraft { name: string; offBudget: boolean; balance: string; date: string }
export interface CreationInput { name: string; offBudget: boolean; openingBalanceMinor: number; openingDate: string; expectedMovementContext: string }
export interface CreationDetails { name: string; offBudget: boolean; openingBalanceMinor: number; openingDate: string; currency: string }
export interface CreationReview extends CreationDetails { reviewToken: string }
export interface CreationReceipt extends CreationDetails { id: string }
export interface CreationScope { mode: 'all' | 'selected'; accountIds: string[]; activeAccountIds?: string[]; accountNames?: string[]; label?: string; warning?: string }
export interface AccountsRefresh { accounts: Account[]; scope: CreationScope }
export type CreationReadback = 'unverified' | 'excluded' | 'ready' | 'currency-pending' | 'scope-pending';

export function confirmCreatedAccount({ accounts, scope }: AccountsRefresh, receipt: CreationReceipt): CreationReadback {
  const matches = accounts.filter(account => account.id === receipt.id);
  const account = matches[0];
  if (matches.length !== 1 || account?.name !== receipt.name || account.closed !== false || account.offBudget !== receipt.offBudget) return 'unverified';
  if (account.currencyCode !== receipt.currency) return 'currency-pending';
  const expectedActive = scope.mode === 'all' || scope.accountIds.includes(receipt.id);
  const active = scope.activeAccountIds?.includes(receipt.id);
  if (scope.warning || expectedActive !== active) return 'scope-pending';
  return active ? 'ready' : 'excluded';
}

export function accountsScreenState(route: string, current: boolean, updating: boolean) {
  const active = route === '/accounts';
  return { active, pending: active && updating, failed: active && !updating && !current,
    available: active && !updating && current, hideScope: active && (!current || updating) };
}

export function openingBalance(raw: string): number | null {
  const value = raw.trim();
  const unsigned = value.replace(/^[+-]/u, '');
  if (unsigned !== unsigned.trimStart()) return null;
  const cents = parseLedgerAmount(unsigned.replace(/^0+(?=\d)/u, ''));
  return cents === null ? null : value.startsWith('-') && cents !== 0 ? -cents : cents;
}

function validDate(value: string) {
  return isCivilDate(value) && value <= currentDate();
}

export function creationInput(draft: CreationDraft, budget: MovementBudgetSnapshot): CreationInput | null {
  const name = draft.name.trim();
  const amount = openingBalance(draft.balance);
  return !name || name.length > 120 || /[\p{Cc}\p{Cf}]/u.test(name) || amount === null || !validDate(draft.date) ? null : {
    name, offBudget: draft.offBudget, openingBalanceMinor: amount, openingDate: draft.date,
    expectedMovementContext: budget.movementContext,
  };
}

function responseMatches(value: unknown, input: CreationInput, currency: string): value is CreationDetails {
  if (typeof value !== 'object' || value === null) return false;
  const actual = value as Partial<CreationDetails>;
  return actual.name === input.name && actual.offBudget === input.offBudget && actual.openingBalanceMinor === input.openingBalanceMinor &&
    actual.openingDate === input.openingDate && actual.currency === currency;
}

export function parseReview(value: unknown, input: CreationInput, currency: string): CreationReview | null {
  if (!responseMatches(value, input, currency)) return null;
  const review = value as Partial<CreationReview>;
  return typeof review.reviewToken === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(review.reviewToken) ? review as CreationReview : null;
}

export function parseReceipt(value: unknown, input: CreationInput, currency: string): CreationReceipt | null {
  if (!responseMatches(value, input, currency)) return null;
  const receipt = value as Partial<CreationReceipt>;
  return typeof receipt.id === 'string' && receipt.id.length > 0 ? receipt as CreationReceipt : null;
}

export async function assertCurrentBudget(budget: MovementBudgetSnapshot | null): Promise<MovementBudgetSnapshot> {
  if (!budget || !sameMovementBudgetSnapshot(budget, await readMovementBudgetSnapshot())) {
    throw new Error('El presupuesto activo ha cambiado o no se puede comprobar. Recarga la aplicación y comprueba el presupuesto antes de crear una cuenta.');
  }
  return budget;
}

export async function readBudgetCurrency(budget: MovementBudgetSnapshot | null): Promise<string> {
  await assertCurrentBudget(budget);
  const response = await fetch('/api/v1/preferences/currency', { cache: 'no-store', headers: { Accept: 'application/json' } });
  const body = await response.json() as { data?: { budgetCurrency?: unknown } };
  const currency = body.data?.budgetCurrency;
  if (!response.ok || typeof currency !== 'string' || !/^[A-Z]{3}$/u.test(currency)) throw new Error('No se pudo comprobar la divisa del presupuesto. Recarga para intentarlo de nuevo.');
  await assertCurrentBudget(budget);
  return currency;
}

export async function refreshCreatedAccounts(budget: MovementBudgetSnapshot | null): Promise<AccountsRefresh> {
  await assertCurrentBudget(budget);
  const data = async <T>(path: string): Promise<T> => {
    const response = await fetch(path, { cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error();
    return (await response.json() as { data: T }).data;
  };
  const [accounts, scope] = await Promise.all([data<Account[]>('/api/v1/accounts'), data<CreationScope>('/api/v1/preferences/accounts')]);
  if (!Array.isArray(accounts) || !accounts.every(account => typeof account?.id === 'string' && typeof account.name === 'string' && typeof account.closed === 'boolean' && typeof account.offBudget === 'boolean') ||
      !scope || !['all', 'selected'].includes(scope.mode) || !Array.isArray(scope.accountIds) || !scope.accountIds.every(id => typeof id === 'string') ||
      !Array.isArray(scope.activeAccountIds) || !scope.activeAccountIds.every(id => typeof id === 'string')) throw new Error();
  await assertCurrentBudget(budget);
  return { accounts, scope };
}

export async function sendAccountCreation(path: '/api/v1/accounts/preview' | '/api/v1/accounts', body: object) {
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => null) as { data?: unknown; error?: { code?: string } } | null;
  return { status: response.status, ok: response.ok, data: payload?.data, code: payload?.error?.code };
}
