import { afterEach, expect, it, vi } from 'vitest';
import type { BudgetTransaction } from '@personal-budget/finance-core';
import { cleanupTestApps, createRepository, createTestApp } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

it('paginates merchant findings and permits reviewing findings beyond the first page', async () => {
    const movements: BudgetTransaction[] = Array.from({ length: 101 }, (_, index) => ({
      id: 'merchant-' + index, account: 'account-1', currencyCode: 'EUR', date: '2026-09-10',
      amount: -1_000, category: 'food', payee_name: index === 0 ? 'L'.repeat(180) : 'Comercio ' + index,
    }));
    const app = await createTestApp(createRepository({
      listTransactions: vi.fn(async (_account, startDate, endDate) =>
        movements.filter((item) => item.date >= startDate && item.date <= endDate)),
    }));
    const base = '/api/v1/intelligence/findings?startDate=2026-09-01&endDate=2026-09-30&enabledAnomalyKinds=new-payee&findingType=financial-anomaly';
    const first = await app.inject({ method: 'GET', url: base });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.pagination).toMatchObject({ total: 101, offset: 0, limit: 100 });
    expect(first.json().data.findings.every((item: { title: string }) => item.title.length <= 200)).toBe(true);
    const second = await app.inject({ method: 'GET', url: base + '&offset=100' });
    const last = second.json().data.findings[0] as { id: string };
    expect(last).toBeDefined();
    expect(second.json().data.pagination).toMatchObject({ total: 101, offset: 100 });
    const reviewed = await app.inject({ method: 'POST', url: '/api/v1/intelligence/review', payload: {
      findingId: last.id, startDate: '2026-09-01', endDate: '2026-09-30', status: 'reviewed',
      enabledAnomalyKinds: ['new-payee'],
    } });
    expect(reviewed.statusCode).toBe(200);
    const pending = await app.inject({ method: 'GET', url: base + '&reviewStatus=new' });
    expect(pending.json().data.pagination.total).toBe(100);
    const reviewedOnly = await app.inject({ method: 'GET', url: base + '&reviewStatus=reviewed' });
    expect(reviewedOnly.json().data.findings.map((item: { id: string }) => item.id)).toEqual([last.id]);
  });

