/**
 * Rounds a percentage to two decimals, mirroring the existing
 * `Number(value.toFixed(2))` behaviour used across the domain.
 * Non-finite input is returned unchanged so callers keep their own validation.
 */
export function roundPercent(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(2)) : value;
}
