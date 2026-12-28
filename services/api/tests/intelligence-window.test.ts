import { afterEach, expect, it, vi } from 'vitest';
import { cleanupTestApps, createRepository, createTestApp, transactions } from './app-test-fixtures.js';

afterEach(async () => {
  vi.useRealTimers();
  await cleanupTestApps();
});

it('reuses inclusive history per account only within a single intelligence request', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
  const listTransactions = vi.fn(async (_account: string, start: string, end: string) =>
    transactions.filter(row => row.date >= start && row.date <= end));
  const app = await createTestApp(createRepository({ listTransactions }));
  const url = '/api/v1/intelligence/findings?startDate=2026-10-01&endDate=2026-10-02';
  for (let count = 1; count <= 2; count++) {
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    expect(listTransactions).toHaveBeenCalledTimes(count);
    expect(listTransactions).toHaveBeenLastCalledWith('account-1', '2025-12-01', '2026-12-15');
  }

  const outside = await app.inject({
    method: 'GET', url: '/api/v1/intelligence/findings?startDate=2025-11-30&endDate=2025-12-01',
  });
  expect(outside.statusCode).toBe(200);
  expect(listTransactions).toHaveBeenCalledWith('account-1', '2025-11-30', '2025-12-01');
});
