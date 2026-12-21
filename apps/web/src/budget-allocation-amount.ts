import { parseLedgerAmount } from './ledger-amount.js';

const MAX_ALLOCATION_MINOR = 100_000_000_000_000;

/** Keep the allocation editor's hundredths scale and validate grouping before removing it. */
export function parseBudgetAllocation(raw: string): number | null {
  const value = raw.trim().replace(/^\+(?=\d)/u, '');
  if (value.length > 23) return null;
  let amount = parseLedgerAmount(value);
  if (amount === null) {
    const grouped = /^(\d{1,3})([., \u00a0\u202f])(\d{3}(?:\2\d{3})*)(?:([.,])(\d{1,2}))?$/u.exec(value);
    if (!grouped || grouped[2] === grouped[4] || (!grouped[4] && /[.,]/u.test(grouped[2]!))) return null;
    const integer = grouped[1]! + grouped[3]!.split(grouped[2]!).join('');
    amount = parseLedgerAmount(integer + '.' + (grouped[5] ?? '00'));
  }
  return amount !== null && amount <= MAX_ALLOCATION_MINOR ? amount : null;
}
