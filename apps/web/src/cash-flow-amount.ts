/** Cash-flow amounts use the same hundredths scale as the ledger and formatter. */
export function parseCashFlowAmount(value: string): number | null {
  const match = /^(\d{1,15})(?:[,.](\d{1,2}))?$/u.exec(value.trim());
  if (!match) return null;
  const amount = BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null;
}
