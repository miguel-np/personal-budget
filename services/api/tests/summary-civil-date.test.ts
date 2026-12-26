import { expect, it } from 'vitest';
import { summaryCivilDate } from '../src/summary-report.js';

it('uses the browser offset at the end of the month and year, without changing the server clock', () => {
  const instant = new Date('2026-04-01T01:00:00Z');
  expect(summaryCivilDate(instant, '-240')).toBe('2026-03-31');
  expect(summaryCivilDate(new Date('2026-12-31T23:30:00Z'), '60')).toBe('2027-01-01');
  for (const invalid of [undefined, '999', '-721', '240.5', ['60'], 'invalid']) {
    expect(summaryCivilDate(instant, invalid)).toBe('2026-04-01');
  }
});
