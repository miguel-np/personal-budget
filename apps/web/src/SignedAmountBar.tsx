/** A common zero and range make signed values visually comparable; numbers remain in text. */
export function SignedAmountBar({ value, values, tone = 'current' }: {
  value: number; values: readonly number[]; tone?: 'current' | 'previous';
}) {
  if (!Number.isFinite(value) || values.some((amount) => !Number.isFinite(amount))) return null;
  const lower = Math.min(0, ...values);
  const upper = Math.max(0, ...values);
  const range = upper - lower;
  const zero = range ? -lower / range * 100 : 0;
  const left = range ? (Math.min(0, value) - lower) / range * 100 : 0;
  const width = range ? Math.abs(value) / range * 100 : 0;
  return <div className="signed-amount-bar" aria-hidden="true">
    <span className={'signed-amount-fill ' + (value < 0 ? 'negative' : tone)} style={{ insetInlineStart: left + '%', width: width + '%' }} />
    <span className="signed-amount-zero" style={{ insetInlineStart: zero + '%' }} />
  </div>;
}
