import { afterEach, describe, expect, it } from 'vitest';
import type { BudgetTransaction } from '@personal-budget/finance-core';
import { cleanupTestApps, createRepository, createTestApp } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

describe('opening balances in local reports', () => {
  it('retains the ledger row and account stock but excludes it from period totals and coverage gaps', async () => {
    const rows: BudgetTransaction[] = [
      { id: 'opening', account: 'account-1', date: '2026-10-01', amount: -20000, category: null, starting_balance_flag: true },
      { id: 'salary', account: 'account-1', date: '2026-10-02', amount: 50000, category: 'salary' },
      { id: 'food', account: 'account-1', date: '2026-10-03', amount: -10000, category: 'food' },
    ];
    const app = await createTestApp(createRepository({ listTransactions: async (_id, start, end) => rows.filter(row => row.date >= start && row.date <= end) }));
    const summary = await app.inject({ method: 'GET', url: '/api/v1/reports/summary?startDate=2026-10-01&endDate=2026-10-31' });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().data).toMatchObject({
      incomeMinor: 50000, expenseMinor: 10000, savingsMinor: 40000, transactionCount: 2,
      excludedOpeningBalanceCount: 1, uncategorizedOutflowMinor: 0,
      coverage: { transactions: { observedCount: 3, excludedOpeningBalanceCount: 1, uncategorizedCount: 0 } },
    });
    const yearly = await app.inject({ method: 'GET', url: '/api/v1/reports/yearly-totals?year=2026' });
    expect(yearly.json().data.months[9]).toMatchObject({ incomeMinor: 50000, expenseMinor: 10000, savingsMinor: 40000, transactionCount: 2 });
    const movements = await app.inject({ method: 'GET', url: '/api/v1/transactions?startDate=2026-10-01&endDate=2026-10-31' });
    expect(movements.json().data).toContainEqual(expect.objectContaining({ id: 'opening', amount: -20000, starting_balance_flag: true }));
    const accounts = await app.inject({ method: 'GET', url: '/api/v1/accounts' });
    expect(accounts.json().data).toContainEqual(expect.objectContaining({ id: 'account-1', currentBalanceMinor: 200000 }));
  });
  it('does not use a same-day opening balance as a matched bill or consolidate a future opening as income', async () => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const tomorrow = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
    const rows: BudgetTransaction[] = [
      { id: 'opening-today', account: 'account-1', date: today, amount: -20000, category: null, payee_name: 'Factura', starting_balance_flag: true },
      { id: 'opening-future', account: 'account-1', date: tomorrow, amount: 100000, category: 'salary', currencyCode: 'USD', starting_balance_flag: true },
    ];
    const app = await createTestApp(createRepository({ listTransactions: async (_id, start, end) => rows.filter(row => row.date >= start && row.date <= end) }));
    const saved = await app.inject({ method: 'POST', url: '/api/v1/planning/commitments',
      payload: { title: 'Factura', amountMinor: 20000, date: today, direction: 'expense', frequency: 'monthly' } });
    expect(saved.statusCode).toBe(201);
    const response = await app.inject({ method: 'POST', url: '/api/v1/cash-flow/project', payload: { horizonDays: 7 } });
    expect(response.statusCode).toBe(200);
    const result = response.json().data;
    expect(result.openingBalanceMinor).toBe(200000);
    expect(result.actualEvents).toEqual([]);
    expect(result.duplicateCommitmentIds).toEqual([]);
    expect(result.confirmedRecurringEvents).toContainEqual(expect.objectContaining({ date: today, amountMinor: -20000 }));
    expect(result.projection.warnings).toContain('Hay saldos iniciales con fecha posterior a la de corte. No se incluyen como cobros o pagos en la proyección.');
    expect(result.projection.warnings.join(' ')).not.toContain('falta de divisa nativa');
  });

});
