import { afterEach, expect, it, vi } from 'vitest';
import { cleanupTestApps, createRepository, createTestApp } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

it('reads each account once and reconciles every month with the normal report, including leap day', async () => {
  const rows = ['2024-01-01', '2024-02-29', '2024-12-31'].map((date, index) => ({
    date,
    id: String(index),
    amount: -(index + 1) * 100,
    account: 'account-1',
    currencyCode: 'EUR',
    category: 'food',
  }));
  const listTransactions = vi.fn(async (_id: string, start: string, end: string) =>
    rows.filter((row) => row.date >= start && row.date <= end),
  );
  const app = await createTestApp(createRepository({ listTransactions }));
  const response = await app.inject('/api/v1/reports/yearly-totals?year=2024');
  expect(response.statusCode).toBe(200);
  expect(listTransactions).toHaveBeenCalledTimes(1);
  expect(response.body).not.toContain('account-1');
  expect(response.json().data.months).toHaveLength(12);
  for (const month of response.json().data.months) {
    const monthly = await app.inject('/api/v1/reports/summary?startDate=' + month.startDate + '&endDate=' + month.endDate);
    const { warningCount, ...totals } = month;
    expect(monthly.json().data).toMatchObject(totals);
    expect(monthly.json().data.warnings).toHaveLength(warningCount);
  }
  expect((await app.inject('/api/v1/reports/yearly-totals?year=2101')).statusCode).toBe(400);
});
