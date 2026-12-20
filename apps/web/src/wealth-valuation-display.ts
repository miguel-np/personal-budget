import { currencyMinorUnitExponent } from './export-utils.js';
import type { Valuation } from './wealth-types.js';

const locale = 'es-ES';
const knownCurrencies = new Set(Intl.supportedValuesOf?.('currency'));

export function formatValuationAmount({ amountMinor, currency }: Pick<Valuation, 'amountMinor' | 'currency'>): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return 'No disponible';
  try {
    const exponent = currencyMinorUnitExponent(currency);
    // Intl defaults to two digits for unrecognized codes. Non-default precision
    // also covers known accounting units such as CLF, absent from its currency list.
    if (!knownCurrencies.has(currency) && exponent === 2) return 'No disponible';
    const scale = 10n ** BigInt(exponent);
    const exact = BigInt(amountMinor);
    const currencyFormat = new Intl.NumberFormat(locale, {
      style: 'currency', currency, minimumFractionDigits: exponent, maximumFractionDigits: exponent,
    });
    const parts = currencyFormat.formatToParts(exact / scale);
    const fraction = exponent === 0 ? '' : new Intl.NumberFormat(locale, {
      useGrouping: false, minimumIntegerDigits: exponent,
    }).format(exact % scale);
    return parts.map((part) => part.type === 'fraction' ? fraction : part.value).join('');
  } catch {
    return 'No disponible';
  }
}
