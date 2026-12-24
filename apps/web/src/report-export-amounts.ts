import { formatMoney } from './finance-format.js';

function assertLedgerAmount(amount: number, currency: string): void {
  if (!Number.isSafeInteger(amount) || !/^[A-Za-z]{3}$/.test(currency.trim())) {
    throw new Error('No se puede representar el importe sin una divisa válida y un entero seguro.');
  }
}

/** Actual and the consolidated reports use two implied decimal places for every currency. */
export function reportLedgerAmountAsMajor(amount: number, currency: string): number {
  assertLedgerAmount(amount, currency);
  return amount / 100;
}

export function formatReportLedgerAmount(amount: number, currency: string, locale: 'es-ES' | 'en-GB'): string {
  assertLedgerAmount(amount, currency);
  return formatMoney(amount, currency, locale);
}
