/** Parse nonnegative amounts in the ledger and formatter’s hundredths scale. */
export function parseLedgerAmount(value: string): number | null {
  const match = /^(\d{1,15})(?:[,.](\d{1,2}))?$/u.exec(value.trim());
  if (!match) return null;
  const amount = BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null;
}

export function ledgerAmountInput(amountMinor: number): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return '';
  const minor = BigInt(amountMinor);
  const fraction = minor % 100n;
  return String(minor / 100n) + (fraction ? '.' + String(fraction).padStart(2, '0') : '');
}

/** Ambiguous thousands separators are rejected; users can enter 1234,56 or 1234.56. */
export function parseAmountInput(raw: string): number | null {
  const value = raw.trim();
  const unsigned = value.replace(/^[+-]/, '');
  if (unsigned !== unsigned.trimStart()) return null;
  const magnitude = parseLedgerAmount(unsigned.replace(/^0+(?=\d)/, ''));
  if (!magnitude) return null;
  return value.startsWith('-') ? -magnitude : magnitude;
}
