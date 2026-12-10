import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';

const config: AppConfig = {
  environment: 'test', host: '127.0.0.1', port: 3000, apiMaxInFlightRequests: 96, logLevel: 'silent',
  actualServerURL: 'http://127.0.0.1:5006', actualDataDir: './.local/actual-api',
  ollamaBaseURL: 'http://127.0.0.1:11434', aiEnabled: false, aiCategoryClassificationEnabled: false,
  aiCategoryClassificationIncludePayee: true, ollamaTimeoutMs: 120_000, aiMaxContextChars: 4_000,
  webSearchEnabled: false, webSearchBaseURL: 'http://127.0.0.1:8080', webSearchTimeoutMs: 8_000,
  webSearchMaxResults: 5, webSearchMaxQueryChars: 300, webSearchMaxResponseBytes: 131_072,
  budgetCurrency: 'EUR', allowedOrigins: ['http://127.0.0.1:5173'],
};
const accounts = [{ id: 'account-1', name: 'Cuenta', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 200_000 }];
const categories = [
  { id: 'salary', name: 'Salario', groupId: 'income', isIncome: true },
  { id: 'food', name: 'Alimentación', groupId: 'spend', isIncome: false },
];
let app: Awaited<ReturnType<typeof buildApp>> | undefined;
let directory: string | undefined;
async function startApp(transactions: readonly BudgetTransaction[]) {
  directory = await mkdtemp(join(tmpdir(), 'personal-budget-insights-'));
  const repository: BudgetRepository = {
    isConfigured: true,
    listAccounts: async () => accounts,
    listCategories: async () => categories,
    listTransactions: async () => transactions,
  };
  app = await buildApp({ repository, config: { ...config, actualDataDir: directory }, logger: false });
  return app;
}
afterEach(async () => {
  vi.useRealTimers();
  await app?.close();
  app = undefined;
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

describe('small-expense and recurring-currency insights', () => {
  it('groups small expenses by native currency and exposes source evidence without ledger writes', async () => {
    const transactions: readonly BudgetTransaction[] = [
      { id: 'coffee-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-01', amount: -250, category: 'food', payee_name: 'Café Norte' },
      { id: 'coffee-2', account: 'account-1', currencyCode: 'EUR', date: '2026-10-08', amount: -250, category: 'food', payee_name: 'Cafe-Norte' },
      { id: 'coffee-3', account: 'account-1', currencyCode: 'EUR', date: '2026-10-15', amount: -250, category: 'food', payee_name: 'Café Norte' },
      { id: 'coffee-refund', account: 'account-1', currencyCode: 'EUR', date: '2026-10-17', amount: 100, category: 'food', payee_name: 'Café Norte' },
      { id: 'internal-transfer', account: 'account-1', currencyCode: 'EUR', date: '2026-10-20', amount: -90_000, transfer_id: 'pair' },
    ];
    const api = await startApp(transactions);
    const response = await api.inject({
      method: 'GET', url: '/api/v1/insights/small-expenses?startDate=2026-10-01&endDate=2026-10-31',
    });
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.totalSmallExpenseGroups).toBe(1);
    expect(data.groups[0]).toMatchObject({
      payeeLabel: 'cafe norte', accountId: 'account-1', categoryId: 'food', currencyCode: 'EUR',
      occurrenceCount: 3, grossAmountMinor: 750, refundCount: 1, refundAmountMinor: 100,
      netObservedAmountMinor: 650, sourceTransactionCount: 4,
    });
    expect(data.groups[0].recurrence).toMatchObject({
      confidence: 'candidate_only', estimatedIntervalDays: 7, annualizedEstimateMinor: 13_036,
    });
    expect(data.excluded.transfers).toBe(1);
  });

  it('keeps recurring candidates separate by native currency and skips unconvertible projection events', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'));
    const asOfDate = '2026-11-15';
    const transactions: BudgetTransaction[] = ['EUR', 'USD'].flatMap((currencyCode) =>
      [-90, -60, -30].map((days, index) => {
        const date = new Date(asOfDate + 'T00:00:00.000Z');
        date.setUTCDate(date.getUTCDate() + days);
        return {
          id: currencyCode + '-history-' + index, account: 'account-1', currencyCode,
          date: date.toISOString().slice(0, 10), amount: -1_200, category: 'food', payee_name: 'Streaming service',
        };
      }),
    );
    const api = await startApp(transactions);
    const response = await api.inject({
      method: 'POST', url: '/api/v1/cash-flow/project', payload: { horizonDays: 90 },
    });
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    const eur = data.recurringCandidates.find((item: { currencyCode: string }) => item.currencyCode === 'EUR');
    const usd = data.recurringCandidates.find((item: { currencyCode: string }) => item.currencyCode === 'USD');
    expect(eur).toMatchObject({ currencyCode: 'EUR', upcomingEventsCount: 2 });
    expect(usd).toMatchObject({ currencyCode: 'USD', nextDate: null, upcomingEventsCount: 0 });
    expect(usd.warnings.some((warning: string) => warning.includes('falta una conversión válida'))).toBe(true);
    expect(data.recurringCandidateEvents.every((event: { amountMinor: number }) => event.amountMinor === -1_200)).toBe(true);
    expect(data.projection.sourceTotals.recurring_candidate.eventCount).toBe(0);
  });
});
