import { formatMinorAmount } from './export-utils.js';
import { getFinanceLocale, isCivilDate } from './finance-format.js';

interface Period { startDate: string; endDate: string }
interface Group { accountId: string; firstDate: string; lastDate: string }

// The API reports these amounts in native minor units, including series and estimates.
export function smallExpenseMoney(amount: number, currency: string, unavailable = 'Importe no disponible'): string {
  const locale = getFinanceLocale();
  if (!Number.isSafeInteger(amount) || !/^[A-Z]{3}$/u.test(currency) || currency === 'XXX' ||
      !new Intl.DisplayNames(locale, { type: 'currency', fallback: 'none' }).of(currency)) return unavailable;
  return formatMinorAmount(amount, currency, locale);
}

export function expenseScopeKey(ids: readonly string[]): string {
  return JSON.stringify([...ids].sort());
}

export function matchesSmallExpenses(
  expected: Period, scopeKey: string, scope: { accountIds: readonly string[] } | undefined,
  data: { period: Period; thresholdMajor: number; groups: readonly Group[] },
): boolean {
  const ids = scope?.accountIds;
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && id.trim()) ||
      new Set(ids).size !== ids.length || expenseScopeKey(ids) !== scopeKey ||
      data.period?.startDate !== expected.startDate || data.period.endDate !== expected.endDate ||
      data.thresholdMajor !== 5 || !Array.isArray(data.groups)) return false;
  const accounts = new Set(ids);
  return data.groups.every(group => group && accounts.has(group.accountId) &&
    isCivilDate(group.firstDate) && isCivilDate(group.lastDate) &&
    expected.startDate <= group.firstDate && group.firstDate <= group.lastDate && group.lastDate <= expected.endDate);
}
