import { afterEach, expect, it } from 'vitest';
import { setFinanceLocale } from '../src/finance-format.js';
import { expenseScopeKey, matchesSmallExpenses, smallExpenseMoney } from '../src/small-expense-display.js';

afterEach(() => setFinanceLocale('es-ES'));

it('formats signed native minor units without dropping precision or guessing unknown currencies', () => {
  expect(smallExpenseMoney(3, 'JPY')).toMatch(/^3\s*(JPY|¥)$/u);
  expect(smallExpenseMoney(-3001, 'KWD')).toMatch(/-3,001\s*KWD/u);
  expect(smallExpenseMoney(300, 'EUR')).toMatch(/3,00\s*€/u);
  expect(smallExpenseMoney(100, 'ZZZ')).toBe('Importe no disponible');
  expect(smallExpenseMoney(NaN, 'USD')).toBe('Importe no disponible');
  setFinanceLocale('en-GB');
  expect(smallExpenseMoney(725, 'KWD')).toContain('0.725');
  expect(smallExpenseMoney(Number.MAX_SAFE_INTEGER, 'KWD')).toContain('9,007,199,254,740.991');
});

it('rejects mismatched periods, accounts, thresholds and out-of-scope groups', () => {
  const period = { startDate: '2026-03-01', endDate: '2026-03-31' };
  const key = expenseScopeKey(['a', 'b']);
  const group = { accountId: 'b', firstDate: period.startDate, lastDate: period.endDate };
  const data = { period, groups: [group], thresholdMajor: 5 };
  const scope = { accountIds: ['b', 'a'] };
  expect(matchesSmallExpenses(period, key, scope, data)).toBe(true);
  for (const accountIds of [['a'], ['a', 'a'], ['a|b']]) {
    expect(matchesSmallExpenses(period, key, { accountIds }, data)).toBe(false);
  }
  expect(matchesSmallExpenses(period, key, undefined, data)).toBe(false);
  for (const changed of [{ period: { ...period, endDate: '2026-04-01' } }, { thresholdMajor: 10 },
    { groups: [{ ...group, accountId: 'c' }] }, { groups: [{ ...group, firstDate: '2026-02-28' }] }]) {
    expect(matchesSmallExpenses(period, key, scope, { ...data, ...changed })).toBe(false);
  }
});
