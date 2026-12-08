import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';

const config: AppConfig = {
  environment: 'test', host: '127.0.0.1', port: 3000,
    apiMaxInFlightRequests: 96, logLevel: 'silent',
  actualServerURL: 'http://127.0.0.1:5006', actualDataDir: './.local/actual-api',
  ollamaBaseURL: 'http://127.0.0.1:11434', aiEnabled: false, aiCategoryClassificationEnabled: false,
  aiCategoryClassificationIncludePayee: true, ollamaTimeoutMs: 120_000, aiMaxContextChars: 4_000,
  webSearchEnabled: false, webSearchBaseURL: 'http://127.0.0.1:8080', webSearchTimeoutMs: 8_000,
  webSearchMaxResults: 5, webSearchMaxQueryChars: 300, webSearchMaxResponseBytes: 131_072,
  budgetCurrency: 'EUR', allowedOrigins: ['http://127.0.0.1:5173'],
};

function plusDays(date: string, days: number): string {
  const result = new Date(date + 'T00:00:00.000Z');
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

describe('cash-flow projection on the cut-off date', () => {
  let directory: string | undefined;
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'));
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app?.close();
    app = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it('includes same-day commitments but skips those already recorded in Actual today', async () => {
    directory = await mkdtemp(join(tmpdir(), 'personal-budget-cash-flow-today-'));
    const today = new Date().toISOString().slice(0, 10);
    const recorded: BudgetTransaction = {
      id: 'today-internet', account: 'account-1', currencyCode: 'EUR', date: today,
      amount: -15_000, category: 'food', payee_name: 'Factura internet', cleared: true,
    };
    const repository: BudgetRepository = {
      isConfigured: true,
      listAccounts: async () => [{ id: 'account-1', name: 'Cuenta', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 200_000 }],
      listCategories: async () => [{ id: 'food', name: 'Alimentación', groupId: 'spend', isIncome: false }],
      listTransactions: async () => [recorded],
    };
    app = await buildApp({ repository, config: { ...config, actualDataDir: directory }, logger: false });
    for (const [title, amountMinor] of [['Factura internet', 15_000], ['Seguro hoy', 20_000]] as const) {
      const created = await app.inject({
        method: 'POST', url: '/api/v1/planning/commitments',
        payload: { title, amountMinor, date: today, direction: 'expense', frequency: 'monthly' },
      });
      expect(created.statusCode).toBe(201);
    }

    const response = await app.inject({ method: 'POST', url: '/api/v1/cash-flow/project', payload: { horizonDays: 7 } });
    expect(response.statusCode).toBe(200);
    const result = response.json().data;
    expect(result.confirmedRecurringEvents).toHaveLength(1);
    expect(result.confirmedRecurringEvents[0]).toMatchObject({ date: today, amountMinor: -20_000, label: 'Seguro hoy' });
    expect(result.duplicateCommitmentIds).toHaveLength(1);
    expect(result.endDate).toBe(plusDays(today, 6));
  });

  it('does not persist state or call repository writes when projecting (MCP project_cash_flow)', async () => {
    directory = await mkdtemp(join(tmpdir(), 'personal-budget-cash-flow-readonly-'));
    const repository: BudgetRepository = {
      isConfigured: true,
      listAccounts: async () => [{ id: 'account-1', name: 'Cuenta', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 100_000 }],
      listCategories: async () => [],
      listTransactions: async () => [],
    };
    app = await buildApp({ repository, config: { ...config, actualDataDir: directory }, logger: false });
    const before = await readdir(directory, { recursive: true });
    const response = await app.inject({ method: 'POST', url: '/api/v1/cash-flow/project', payload: { horizonDays: 30 } });
    expect(response.statusCode).toBe(200);
    expect(await readdir(directory, { recursive: true })).toEqual(before);
  });

  it('sends a restrictive CSP on API responses', async () => {
    const repository: BudgetRepository = {
      isConfigured: true, listAccounts: async () => [], listCategories: async () => [], listTransactions: async () => [],
    };
    app = await buildApp({ repository, config, logger: false });
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.headers['content-security-policy']).toBe("default-src 'none';frame-ancestors 'none'");
  });
});
