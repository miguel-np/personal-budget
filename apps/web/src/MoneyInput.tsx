import type { ComponentPropsWithRef } from 'react';
import { decimalAmount, getFinanceLocale } from './finance-format.js';

type MoneyProps = Omit<ComponentPropsWithRef<'input'>, 'value'> & {
  value: string;
  currency?: string | null;
  minor: number | null;
  scale?: { digits: number; exact: string };
};

// Keep the original draft in the input, including its sign and decimal separator.
export function MoneyInput({ value, currency, minor, scale, ...props }: MoneyProps) {
  const locale = getFinanceLocale();
  const symbol = currency && /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat(locale, { style: 'currency', currency }).formatToParts(0).find(part => part.type === 'currency')?.value
    : undefined;
  const display = minor !== null && Number.isSafeInteger(minor)
    ? new Intl.NumberFormat(locale, { minimumFractionDigits: scale?.digits ?? 2, maximumFractionDigits: scale?.digits ?? 2 })
      .format(scale ? scale.exact as Intl.StringNumericLiteral : decimalAmount(minor))
    : undefined;
  return <span className="money-field">
    <input type="text" inputMode="decimal" autoComplete="off" {...props} value={value}
      aria-invalid={props['aria-invalid'] || (value.trim() && minor === null ? true : undefined)} />
    <span aria-hidden="true" data-amount={display} data-currency={symbol} />
  </span>;
}
