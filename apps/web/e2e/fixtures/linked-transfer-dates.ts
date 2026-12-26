// The fixture server captures its date once at startup. Derive the target
// from that transaction, not the runner clock (which may cross midnight).
export function linkedTransferDateRange(sourceDate: string) {
  const previous = new Date(sourceDate + 'T00:00:00.000Z');
  previous.setUTCDate(previous.getUTCDate() - 1);
  const dateValue = previous.toISOString().slice(0, 10);
  return { dateValue, url: '/movements?' + new URLSearchParams({ startDate: dateValue, endDate: sourceDate }) };
}
