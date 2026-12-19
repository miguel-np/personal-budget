import { isCivilDate } from './finance-format.js';
import type { OfxParseResult } from './ofx-import.js';
import type { ImportRecord } from './movement-types.js';

// Keep cent precision when converting integer hundredths for display.
const DISPLAYABLE_MINOR_LIMIT = 2 ** 52 - 1;

export function statementControlCurrency(ofx: Pick<OfxParseResult, 'controlCurrencyCode'> | null): string | null {
  const code = ofx?.controlCurrencyCode;
  return code && Intl.supportedValuesOf?.('currency').includes(code) ? code : null;
}

interface StatementTotals {
  readonly currency: string;
  readonly charges: number;
  readonly credits: number;
  readonly net: number;
}

export function summarizePreparedRows(records: readonly Pick<ImportRecord, 'date' | 'amount'>[], currency: string | null): {
  readonly dateRange: { readonly start: string; readonly end: string };
  readonly totals: StatementTotals | null;
} | null {
  const first = records[0];
  if (!first) return null;
  let start = first.date;
  let end = first.date;
  let charges = 0;
  let credits = 0;
  let safe = true;
  for (const { date, amount } of records) {
    if (!isCivilDate(date)) return null;
    if (date < start) start = date;
    if (date > end) end = date;
    if (!currency || !safe) continue;
    if (!Number.isSafeInteger(amount)) {
      safe = false;
      continue;
    }
    if (amount < 0) charges -= amount;
    else credits += amount;
    safe = charges <= DISPLAYABLE_MINOR_LIMIT && credits <= DISPLAYABLE_MINOR_LIMIT;
  }
  return { dateRange: { start, end }, totals: currency && safe ? { currency, charges, credits, net: credits - charges } : null };
}
