import type { ComponentProps } from 'react';
import { amountInput, fractionDigits, parseMinor } from './debt-planner-format.js';
import { MoneyInput } from './MoneyInput.js';

// Debt schedules use the currency's scale, which can differ from the ledger's hundredths.
export function DebtAmountInput({ currency, value, positive, ...props }:
  Omit<ComponentProps<typeof MoneyInput>, 'minor' | 'currency' | 'scale'> & { currency: string; positive?: boolean }) {
  let minor: number | null = null;
  try {
    minor = parseMinor(value, currency, '');
  } catch {
    // Let the form provide its field-specific message on submission.
  }
  if (positive && minor === 0) minor = null;
  return <MoneyInput {...props} currency={currency} value={value} minor={minor}
    scale={{ digits: fractionDigits(currency), exact: minor === null ? '' : amountInput(minor, currency) }} />;
}
