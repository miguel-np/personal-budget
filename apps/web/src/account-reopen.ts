import type { Account } from './AccountLedgerRow.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { assertCurrentBudget, refreshCreatedAccounts, type AccountsRefresh } from './account-creation.js';

export interface ReopenScope { mode: 'all' | 'selected'; accountIds: string[] }
export interface ReopenDetails { id: string; name: string; closed: boolean; offBudget: boolean; currencyCode: string | null; scope: ReopenScope; includedAfterReopen: boolean }
export interface ReopenReview extends ReopenDetails { reviewToken: string }
export interface ReopenPrepared { body: { accountId: string; expectedMovementContext: string }; expected: ReopenDetails }
export type ScopeReadback = 'included' | 'excluded' | 'changed' | 'pending';

function parseRawScope(value: unknown): ReopenScope | null {
  if (typeof value !== 'object' || value === null) return null;
  const scope = value as Partial<ReopenScope>;
  if ((scope.mode !== 'all' && scope.mode !== 'selected') || !Array.isArray(scope.accountIds) || scope.accountIds.length > 500) return null;
  if (!scope.accountIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 128 && id.trim() === id) || new Set(scope.accountIds).size !== scope.accountIds.length || (scope.mode === 'all' && scope.accountIds.length !== 0)) return null;
  return { mode: scope.mode, accountIds: [...scope.accountIds] };
}
export function sameReopenScope(left: ReopenScope, right: ReopenScope): boolean {
  return left.mode === right.mode && left.accountIds.length === right.accountIds.length && left.accountIds.every((id, index) => id === right.accountIds[index]);
}
function included(scope: ReopenScope, id: string) { return scope.mode === 'all' || scope.accountIds.includes(id); }
function verifiedNative(account: Account): account is Account & { nativeCurrencyCode: string | null } {
  return account.nativeCurrencyCode === null || (typeof account.nativeCurrencyCode === 'string' && /^[A-Z]{3}$/u.test(account.nativeCurrencyCode));
}
function accountMatches(account: Account, details: ReopenDetails) {
  return account.id === details.id && account.name === details.name && account.closed === details.closed && account.offBudget === details.offBudget && account.nativeCurrencyCode === details.currencyCode;
}
function matchesAccount(accounts: readonly Account[], details: ReopenDetails): boolean {
  const matches = accounts.filter(account => account.id === details.id);
  return matches.length === 1 && accountMatches(matches[0]!, details);
}
export async function assertReopenBudget(budget: MovementBudgetSnapshot | null): Promise<MovementBudgetSnapshot> {
  try { return await assertCurrentBudget(budget); }
  catch { throw new Error('El presupuesto activo ha cambiado o no se puede comprobar. Recarga antes de revisar la reapertura.'); }
}
export async function readReopenAccounts(budget: MovementBudgetSnapshot | null): Promise<AccountsRefresh> {
  try { return await refreshCreatedAccounts(budget); }
  catch { throw new Error('No se pudo comprobar el presupuesto activo, la cuenta y la selección del análisis. Recarga la aplicación.'); }
}
export function prepareReopen(account: Account, refreshed: AccountsRefresh, budget: MovementBudgetSnapshot): ReopenPrepared {
  if (!account.closed || !verifiedNative(account)) throw new Error('No se puede comprobar que la cuenta esté cerrada y cuál es su divisa nativa. Recarga el listado.');
  const scope = parseRawScope(refreshed.scope);
  if (!scope) throw new Error('No se puede comprobar la selección guardada del análisis.');
  const expected: ReopenDetails = { id: account.id, name: account.name, closed: true, offBudget: account.offBudget, currencyCode: account.nativeCurrencyCode, scope, includedAfterReopen: included(scope, account.id) };
  if (!matchesAccount(refreshed.accounts, expected)) throw new Error('La cuenta ya no coincide con el listado actual. Recarga antes de reabrirla.');
  return { body: { accountId: account.id, expectedMovementContext: budget.movementContext }, expected };
}
function matchesDetails(value: unknown, expected: ReopenDetails): value is ReopenDetails {
  if (typeof value !== 'object' || value === null) return false;
  const actual = value as Partial<ReopenDetails>;
  const scope = parseRawScope(actual.scope);
  return Boolean(scope && sameReopenScope(scope, expected.scope) && actual.id === expected.id && actual.name === expected.name && actual.closed === expected.closed &&
    actual.offBudget === expected.offBudget && actual.currencyCode === expected.currencyCode && actual.includedAfterReopen === expected.includedAfterReopen);
}
export function parseReopenReview(value: unknown, expected: ReopenDetails): ReopenReview | null {
  if (!matchesDetails(value, expected)) return null;
  const token = (value as Partial<ReopenReview>).reviewToken;
  return typeof token === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(token) ? { ...expected, reviewToken: token } : null;
}
export function parseReopenReceipt(status: number, value: unknown, expected: ReopenDetails): ReopenDetails | null {
  const reopened = { ...expected, closed: false };
  return status === 200 && matchesDetails(value, reopened) && (value as Partial<ReopenReview>).reviewToken === undefined ? reopened : null;
}
function effectiveScopeMatches(refreshed: AccountsRefresh, scope: ReopenScope): boolean {
  if (refreshed.scope.warning) return false;
  const ids = refreshed.accounts.map(account => account.id);
  if (new Set(ids).size !== ids.length) return false;
  const open = new Set(refreshed.accounts.filter(account => !account.closed).map(account => account.id));
  const expected = scope.mode === 'all' ? open : new Set(scope.accountIds);
  if ([...expected].some(id => !open.has(id))) return false;
  const active = refreshed.scope.activeAccountIds;
  return Boolean(active && active.length === expected.size && new Set(active).size === active.length && active.every(id => expected.has(id)));
}
export function confirmReopenedAccount(refreshed: AccountsRefresh, receipt: ReopenDetails): ScopeReadback | null {
  if (receipt.closed !== false || !matchesAccount(refreshed.accounts, receipt)) return null;
  const scope = parseRawScope(refreshed.scope);
  if (!scope) return 'pending';
  if (!sameReopenScope(scope, receipt.scope)) return 'changed';
  if (!effectiveScopeMatches(refreshed, scope)) return 'pending';
  return receipt.includedAfterReopen ? 'included' : 'excluded';
}
export async function postReopen(preview: boolean, body: object) {
  const response = await fetch('/api/v1/accounts/reopen' + (preview ? '/preview' : ''), { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => null) as { data?: unknown; error?: { code?: string } } | null;
  return { status: response.status, data: payload?.data, code: payload?.error?.code };
}
export function reopenRejection(status: number, code: string | undefined): string | null {
  if (status === 429) return 'Hay demasiadas revisiones pendientes. Espera un momento antes de volver a revisar.';
  if (status !== 409) return null;
  switch (code) {
    case 'ACCOUNT_ALREADY_OPEN': return 'La cuenta ya figura abierta. Comprueba el listado.';
    case 'TARGET_NOT_AVAILABLE': return 'La cuenta ya no está disponible. Comprueba el listado.';
    case 'ACCOUNT_REVIEW_REQUIRED': return 'La revisión ya no es válida. Comprueba la cuenta y la selección antes de revisar de nuevo.';
    case 'MOVEMENT_CONTEXT_CHANGED': return 'El presupuesto activo ha cambiado. Recarga antes de volver a revisar.';
    default: return null;
  }
}
