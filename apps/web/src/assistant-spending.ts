import { isCivilDate } from './finance-format.js';

export interface SpendingPeriod {
  readonly startDate: string;
  readonly endDate: string;
}

interface SpendingCategory {
  readonly categoryId: string | null;
  readonly categoryName: string;
  readonly amountMinor: number;
}

export interface SpendingSummary extends SpendingPeriod {
  readonly currency: string;
  readonly expenseMinor: number;
  readonly transactionCount: number;
  readonly unconvertedTransactionCount: number;
  readonly expensesByCategory: readonly SpendingCategory[];
  readonly coverage?: { readonly transactions?: { readonly oldestObservedDate?: unknown; readonly newestObservedDate?: unknown } };
  readonly accountScope: { readonly accountIds: readonly string[]; readonly label: string };
}

interface SpendingCategoryChange extends SpendingCategory {
  readonly previousMinor: number;
  readonly deltaMinor: number;
}

export type SpendingComparison =
  | { readonly state: 'unavailable'; readonly reason: string; readonly onlyObserved?: 'current' | 'previous'; readonly recovery?: 'currency-settings' }
  | { readonly state: 'ready'; readonly deltaMinor: number; readonly changes: readonly SpendingCategoryChange[] };

function isoDate(date: Date): string { return date.toISOString().slice(0, 10); }

export function localToday(): string {
  const now = new Date();
  return [String(now.getFullYear()).padStart(4, '0'), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

export function spendingPeriods(month: string, today: string): { current: SpendingPeriod; previous: SpendingPeriod } | null {
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/u.test(month) || month <= '1000-01' || month > today.slice(0, 7)) return null;
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5));
  const startDate = month + '-01';
  const previousStart = isoDate(new Date(Date.UTC(year, monthNumber - 2, 1)));
  const currentEnd = isoDate(new Date(Date.UTC(year, monthNumber, 0)));
  const previousEnd = isoDate(new Date(Date.UTC(year, monthNumber - 1, 0)));
  if (month !== today.slice(0, 7)) {
    return { current: { startDate, endDate: currentEnd }, previous: { startDate: previousStart, endDate: previousEnd } };
  }
  const lastComparableDay = today.slice(8) < previousEnd.slice(8) ? today.slice(8) : previousEnd.slice(8);
  return {
    current: { startDate, endDate: month + '-' + lastComparableDay },
    previous: { startDate: previousStart, endDate: previousStart.slice(0, 8) + lastComparableDay },
  };
}

const spendingReturnParam = 'spendingMonth';

export function spendingReturnMonth(search: string, today: string): string | null {
  const values = new URLSearchParams(search).getAll(spendingReturnParam);
  const month = values.length === 1 ? values[0] : undefined;
  return month && spendingPeriods(month, today) ? month : null;
}

export function spendingReturnHref(target: 'assistant' | 'settings', month: string): string {
  const query = new URLSearchParams({ [spendingReturnParam]: month });
  return target === 'assistant'
    ? '/assistant?' + query + '#assistant-spending-heading'
    : '/settings?' + query + '#settings-currency';
}

export function rememberSpendingReturn(month: string, today: string): void {
  if (!spendingPeriods(month, today)) return;
  const url = new URL(window.location.href);
  if (url.pathname.replace(/\/+$/u, '') !== '/assistant') return;
  url.searchParams.set(spendingReturnParam, month);
  window.history.replaceState(window.history.state, '', url);
}

export function sameSpendingAccounts(current: Pick<SpendingSummary, 'accountScope'>, previous: Pick<SpendingSummary, 'accountScope'>) {
  const valid = (ids: readonly string[]) => Array.isArray(ids) && ids.length > 0 &&
    ids.every(id => typeof id === 'string' && id.trim().length > 0) && new Set(ids).size === ids.length;
  if (!valid(current.accountScope.accountIds) || !valid(previous.accountScope.accountIds)) return false;
  const priorIds = new Set(previous.accountScope.accountIds);
  return priorIds.size > 0 && current.accountScope.accountIds.length === priorIds.size
    && current.accountScope.accountIds.every((id) => priorIds.has(id));
}

function categoryChanges(current: SpendingSummary, previous: SpendingSummary): SpendingCategoryChange[] | null {
  const currentById = new Map(current.expensesByCategory.map((row) => [row.categoryId, row]));
  const previousById = new Map(previous.expensesByCategory.map((row) => [row.categoryId, row]));
  if (currentById.size !== current.expensesByCategory.length || previousById.size !== previous.expensesByCategory.length) return null;
  const rows: SpendingCategoryChange[] = [];
  for (const id of new Set([...currentById.keys(), ...previousById.keys()])) {
    const currentRow = currentById.get(id);
    const previousRow = previousById.get(id);
    const row = currentRow ?? previousRow;
    if (!row) continue;
    const amountMinor = currentRow?.amountMinor ?? 0;
    const previousMinor = previousRow?.amountMinor ?? 0;
    const deltaMinor = amountMinor - previousMinor;
    if (!Number.isSafeInteger(deltaMinor)) return null;
    if (deltaMinor !== 0) rows.push({ ...row, amountMinor, previousMinor, deltaMinor });
  }
  return rows.sort((a, b) => Math.abs(b.deltaMinor) - Math.abs(a.deltaMinor) || a.categoryName.localeCompare(b.categoryName, 'es')).slice(0, 3);
}

function observedAlongsideMissing(observed: SpendingSummary, missing: SpendingSummary): boolean {
  return Number.isSafeInteger(observed.transactionCount) && observed.transactionCount > 0 &&
    missing.transactionCount === 0 && missing.expenseMinor === 0 &&
    observed.unconvertedTransactionCount === 0 && missing.unconvertedTransactionCount === 0 &&
    Number.isSafeInteger(observed.expenseMinor) && /^[A-Z]{3}$/u.test(observed.currency);
}

export function compareSpending(current: SpendingSummary, previous: SpendingSummary): SpendingComparison {
  const unavailable = (reason: string): SpendingComparison => ({ state: 'unavailable', reason });
  if (!current.accountScope.accountIds.length || !previous.accountScope.accountIds.length) {
    return unavailable('No hay cuentas incluidas. Elige las cuentas del análisis y vuelve a comparar.');
  }
  if (!sameSpendingAccounts(current, previous)) return unavailable('Los periodos no usan las mismas cuentas. Vuelve a comparar para aplicar el ámbito actual.');
  if (current.currency !== previous.currency) return unavailable('Los periodos no usan la misma divisa. Vuelve a comparar para aplicar la divisa actual.');
  if ([current, previous].some(item => !/^[A-Z]{3}$/u.test(item.currency) ||
    !Number.isSafeInteger(item.transactionCount) || item.transactionCount < 0 ||
    !Number.isSafeInteger(item.unconvertedTransactionCount) || item.unconvertedTransactionCount < 0 ||
    !Number.isSafeInteger(item.expenseMinor) || !Array.isArray(item.expensesByCategory) ||
    item.expensesByCategory.some(row => !Number.isSafeInteger(row?.amountMinor) || typeof row.categoryName !== 'string'))) {
    return unavailable('No hay datos válidos suficientes para comparar los periodos.');
  }
  if (current.unconvertedTransactionCount || previous.unconvertedTransactionCount) {
    const counts = [current.unconvertedTransactionCount, previous.unconvertedTransactionCount];
    const missingConversion = counts.some((count) => Number.isSafeInteger(count) && count > 0);
    return {
      state: 'unavailable',
      reason: 'Falta la divisa o el cambio de algún movimiento. Revisa las conversiones antes de comparar.',
      ...(missingConversion ? { recovery: 'currency-settings' } : {}),
    };
  }
  if (current.transactionCount === 0 || previous.transactionCount === 0) {
    const onlyObserved = observedAlongsideMissing(current, previous) ? 'current'
      : observedAlongsideMissing(previous, current) ? 'previous' : undefined;
    return {
      state: 'unavailable',
      reason: 'En al menos uno de los periodos no hay movimientos de ingresos o gastos registrados. Eso no confirma que el gasto fuera cero.',
      ...(onlyObserved ? { onlyObserved } : {}),
    };
  }
  const deltaMinor = current.expenseMinor - previous.expenseMinor;
  const changes = categoryChanges(current, previous);
  if (!Number.isSafeInteger(deltaMinor) || !changes) return unavailable('Los importes no se pueden comparar con precisión.');
  return { state: 'ready', deltaMinor, changes };
}

export function observedSpendingDates(period: SpendingSummary): { first: string; last: string } | null {
  const first = period.coverage?.transactions?.oldestObservedDate;
  const last = period.coverage?.transactions?.newestObservedDate;
  return isCivilDate(first) && isCivilDate(last) && first <= last && first >= period.startDate && last <= period.endDate
    ? { first, last } : null;
}

export function spendingMovementsLink(period: SpendingPeriod, categoryId?: string): string {
  const params = new URLSearchParams({ startDate: period.startDate, endDate: period.endDate });
  if (categoryId) params.set('categoryId', categoryId);
  return '/movements?' + params.toString();
}
