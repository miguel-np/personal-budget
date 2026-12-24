import { parseAmountInput } from './ledger-amount.js';
import { MoneyInput } from './MoneyInput.js';
import { formatMoney } from './finance-format.js';

interface NativeCurrencySource {
  currencyCode?: string | null;
  currency_code?: string | null;
}

function nativeCurrency(transaction: NativeCurrencySource): string | null {
  // Explicit null from the ledger means the origin currency is unknown.
  const source = transaction.currencyCode === undefined ? transaction.currency_code : transaction.currencyCode;
  return source && /^[A-Za-z]{3}$/.test(source) ? source : null;
}

export function nativeLedgerAmount(amount: number | null, source: NativeCurrencySource, locale: 'es-ES' | 'en-GB'): string {
  if (amount === null) return 'Importe inválido';
  const currency = nativeCurrency(source);
  return currency ? formatMoney(amount, currency, locale) : amount + ' unidades menores (divisa de origen desconocida)';
}

export function MissingConversion({ amount, source, locale }: {
  amount: number;
  source: NativeCurrencySource;
  locale: 'es-ES' | 'en-GB';
}) {
  const known = Boolean(nativeCurrency(source));
  return <span className="ledger-native-amount" title="No hay conversión válida">
    <strong>{known ? nativeLedgerAmount(amount, source, locale) : amount + ' unidades menores'}</strong>
    {!known && <>{' '}<small>(divisa de origen desconocida)</small></>}
    <small>Sin conversión de análisis</small>
  </span>;
}

export function MovementEditAmount({ source, value, onChange }: {
  source: NativeCurrencySource;
  value: string;
  onChange: (value: string) => void;
}) {
  const known = Boolean(nativeCurrency(source));
  return <label className="field-label">
    {known ? 'Importe (unidades principales)' : 'Importe del registro'}
    <MoneyInput currency={nativeCurrency(source)} minor={parseAmountInput(value)} required autoComplete="off" value={value}
      onChange={(event) => onChange(event.currentTarget.value)} aria-describedby="edit-amount-hint" />
    <small id="edit-amount-hint">{known
      ? 'Ejemplo: 1234,56. No uses separadores de miles.'
      : 'Divisa de origen desconocida. En este campo, 12,34 representa 1234 unidades menores del registro. No uses separadores de miles.'}</small>
  </label>;
}
