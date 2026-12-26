import type { Account } from './AccountLedgerRow.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { assertCurrentBudget, refreshCreatedAccounts, type AccountsRefresh } from './account-creation.js';

export interface RenameDetails { id: string; previousName: string; name: string; closed: boolean; offBudget: boolean; currencyCode: string | null }
export interface RenameReview extends RenameDetails { reviewToken: string }
export interface RenamePrepared { body: { accountId: string; name: string; expectedMovementContext: string }; expected: RenameDetails }
const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
function verifiedNative(account: Account): account is Account & { nativeCurrencyCode: string | null } {
  const raw = account.nativeCurrencyCode;
  return raw === null || (typeof raw === 'string' && /^[A-Z]{3}$/u.test(raw));
}
function accountMatches(account: Account, details: RenameDetails, name: string) {
  return account.id === details.id && account.name === name && account.closed === details.closed && account.offBudget === details.offBudget && account.nativeCurrencyCode === details.currencyCode;
}
export function renameReadbackMatches(accounts: readonly Account[], details: RenameDetails): boolean {
  const matches = accounts.filter(account => account.id === details.id);
  return matches.length === 1 && accountMatches(matches[0]!, details, details.name);
}
export async function assertRenameBudget(budget: MovementBudgetSnapshot | null): Promise<MovementBudgetSnapshot> {
  try { return await assertCurrentBudget(budget); }
  catch { throw new Error('El presupuesto activo ha cambiado o no se puede comprobar. Recarga antes de revisar el nombre.'); }
}
export async function readRenameAccounts(budget: MovementBudgetSnapshot | null): Promise<AccountsRefresh> {
  try { return await refreshCreatedAccounts(budget); }
  catch { throw new Error('No se pudo comprobar el presupuesto activo y el listado de cuentas. Comprueba la conexión o recarga la aplicación.'); }
}
export function prepareRename(account: Account, rawName: string, accounts: readonly Account[], budget: MovementBudgetSnapshot): RenamePrepared {
  const name = rawName.trim();
  if (!name || name.length > 120 || /[\p{Cc}\p{Cf}]/u.test(rawName)) throw new Error('Escribe un nombre válido de hasta 120 caracteres.');
  if (name === account.name) throw new Error('Escribe un nombre distinto del actual.');
  if (!verifiedNative(account)) throw new Error('No se puede comprobar la divisa nativa de esta cuenta. Recarga el listado antes de cambiar su nombre.');
  const expected = { id: account.id, previousName: account.name, name, closed: account.closed, offBudget: account.offBudget, currencyCode: account.nativeCurrencyCode };
  const matches = accounts.filter(item => item.id === account.id);
  if (matches.length !== 1 || !accountMatches(matches[0]!, expected, account.name)) throw new Error('La cuenta ya no coincide con el listado actual. Recarga antes de cambiar su nombre.');
  if (accounts.some(item => item.id !== account.id && nameKey(item.name) === nameKey(name))) throw new Error('Ya hay una cuenta con ese nombre, incluso entre las cerradas.');
  return { body: { accountId: account.id, name, expectedMovementContext: budget.movementContext }, expected };
}
function matchesDetails(value: unknown, expected: RenameDetails): value is RenameDetails {
  if (typeof value !== 'object' || value === null) return false;
  const details = value as Partial<RenameDetails>;
  return details.id === expected.id && details.previousName === expected.previousName && details.name === expected.name &&
    details.closed === expected.closed && details.offBudget === expected.offBudget && details.currencyCode === expected.currencyCode;
}
export function parseRenameReview(value: unknown, expected: RenameDetails): RenameReview | null {
  if (!matchesDetails(value, expected)) return null;
  const token = (value as Partial<RenameReview>).reviewToken;
  return typeof token === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(token) ? { ...expected, reviewToken: token } : null;
}
export function parseRenameReceipt(status: number, value: unknown, expected: RenameDetails): RenameDetails | null {
  return status === 200 && matchesDetails(value, expected) && (value as Partial<RenameReview>).reviewToken === undefined ? expected : null;
}
export async function postRename(preview: boolean, body: object) {
  const response = await fetch('/api/v1/accounts/rename' + (preview ? '/preview' : ''), { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => null) as { data?: unknown; error?: { code?: string } } | null;
  return { status: response.status, data: payload?.data, code: payload?.error?.code };
}
export function renameRejection(status: number, code: string | undefined): string | null {
  if (status === 429) return 'Hay demasiadas revisiones pendientes. Espera un momento antes de volver a revisar.';
  if (status === 400 && code === 'INVALID_REQUEST') return 'La solicitud no es válida. Comprueba el nombre y vuelve a revisar.';
  if (status !== 409) return null;
  switch (code) {
    case 'ACCOUNT_NAME_EXISTS': return 'Ya hay una cuenta con ese nombre, incluso entre las cerradas.';
    case 'ACCOUNT_REVIEW_REQUIRED': return 'La revisión ya no es válida. Comprueba el listado y vuelve a revisar.';
    case 'TARGET_NOT_AVAILABLE': return 'La cuenta ya no coincide con el listado. Recarga antes de cambiar su nombre.';
    case 'MOVEMENT_CONTEXT_CHANGED': return 'El presupuesto activo ha cambiado. Recarga antes de volver a revisar.';
    default: return null;
  }
}
