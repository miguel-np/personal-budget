import { ledgerAmountInput } from './ledger-amount.js';

let configuredLocale: 'es-ES' | 'en-GB' = 'es-ES';

/** Sets the regional format shared by financial views. */
export function setFinanceLocale(locale: 'es-ES' | 'en-GB'): void {
  configuredLocale = locale;
}

export function getFinanceLocale(): 'es-ES' | 'en-GB' {
  return configuredLocale;
}

export function decimalAmount(amountMinor: number): number | Intl.StringNumericLiteral {
  if (!Number.isSafeInteger(amountMinor)) return amountMinor / 100;
  const magnitude = ledgerAmountInput(Math.abs(amountMinor));
  // Intl accepts an exact decimal string, avoiding a rounded intermediate number.
  return (amountMinor < 0 ? '-' + magnitude : magnitude) as Intl.StringNumericLiteral;
}

export function formatMoney(amountMinor: number, currency: string, locale: 'es-ES' | 'en-GB' = configuredLocale): string {
  const normalized = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) {
    return formatUnconvertedMoney(amountMinor, null, locale);
  }
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency', currency: normalized, maximumFractionDigits: 2,
    }).format(decimalAmount(amountMinor));
  } catch {
    return new Intl.NumberFormat(locale, {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(decimalAmount(amountMinor)) + ' ' + normalized;
  }
}

export function formatNullableMoney(amountMinor: number | null, currency: string, locale: 'es-ES' | 'en-GB' = configuredLocale): string {
  return amountMinor === null ? 'Desconocido' : formatMoney(amountMinor, currency, locale);
}

export function formatUnconvertedMoney(amountMinor: number, currency: string | null | undefined, locale: 'es-ES' | 'en-GB' = configuredLocale): string {
  if (currency && /^[A-Za-z]{3}$/.test(currency)) return formatMoney(amountMinor, currency, locale);
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(decimalAmount(amountMinor)) + ' (divisa desconocida)';
}

/** Formats an ISO civil date without converting midnight UTC into a different local day. */
export function formatCivilDate(value: string, locale: 'es-ES' | 'en-GB' = configuredLocale): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const [yearText, monthText, dayText] = value.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const parsed = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(parsed);
}

/** Keeps unknown balances distinct from a true zero and labels raw values when conversion is unavailable. */
export function formatAccountBalance(
  originalBalanceMinor: number | null,
  displayBalanceMinor: number | null | undefined,
  displayCurrency: string,
  sourceCurrency: string | null | undefined,
  locale: 'es-ES' | 'en-GB' = configuredLocale,
): string {
  if (originalBalanceMinor === null) return 'Saldo desconocido';
  if (displayBalanceMinor !== null && displayBalanceMinor !== undefined) {
    return formatMoney(displayBalanceMinor, displayCurrency, locale);
  }
  return formatUnconvertedMoney(originalBalanceMinor, sourceCurrency, locale);
}


export function localIsoDate(): string {
  const now = new Date();
  return [
    String(now.getFullYear()).padStart(4, '0'),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}

export function isCivilDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Read an explicitly selected historical window from the local setup navigation URL. */
export function urlPeriod(search: string = globalThis.location.search, today = localIsoDate()): {
  readonly mode: 'month' | 'custom';
  readonly startDate: string;
  readonly endDate: string;
} {
  const params = new URLSearchParams(search);
  const startDate = params.get('startDate');
  const endDate = params.get('endDate');
  if (isCivilDate(startDate) && isCivilDate(endDate) && startDate <= endDate) {
    return { mode: 'custom', startDate, endDate };
  }
  return { mode: 'month', startDate: today.slice(0, 8) + '01', endDate: today };
}
