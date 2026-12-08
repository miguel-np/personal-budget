import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BudgetAccount, BudgetRepository } from '@personal-budget/finance-core';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import { writeCurrencyPreferences } from '../src/currency-preferences.js';

const account: BudgetAccount = {
  id: 'actual-account-001', name: 'Cuenta corriente', currencyCode: null,
  closed: false, offBudget: false, currentBalanceMinor: 100_000,
};
const config: AppConfig = {
  environment: 'test', host: '127.0.0.1', port: 3000,
    apiMaxInFlightRequests: 96, logLevel: 'silent',
  actualServerURL: 'http://127.0.0.1:5006', actualDataDir: './.local/test-api',
  ollamaBaseURL: 'http://127.0.0.1:11434', aiEnabled: false,
  aiCategoryClassificationEnabled: false, aiCategoryClassificationIncludePayee: true,
  ollamaTimeoutMs: 120_000, aiMaxContextChars: 4_000,
  webSearchEnabled: false, webSearchBaseURL: 'http://127.0.0.1:8080', webSearchTimeoutMs: 8_000,
  webSearchMaxResults: 5, webSearchMaxQueryChars: 300, webSearchMaxResponseBytes: 131_072,
  budgetCurrency: 'EUR', allowedOrigins: ['http://127.0.0.1:5173'],
};
const directories: string[] = [];
const apps: Array<{ close: () => Promise<void> }> = [];

function createRepository(accounts: readonly BudgetAccount[]): BudgetRepository {
  return {
    isConfigured: true,
    listAccounts: async () => accounts,
    listCategories: async () => [],
    listTransactions: async () => [],
  };
}

async function createTestApp(repository: BudgetRepository) {
  const directory = await mkdtemp(join(tmpdir(), 'personal-budget-wealth-calculations-'));
  directories.push(directory);
  const app = await buildApp({ repository, config: { ...config, actualDataDir: directory }, logger: false });
  apps.push(app);
  return { app, directory };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'));
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  vi.useRealTimers();
});

describe('wealth summary financial calculations', () => {
  it('uses a manual account currency override when Actual has no native currency', async () => {
    const { app, directory } = await createTestApp(createRepository([account]));
    const today = new Date().toISOString().slice(0, 10);
    await writeCurrencyPreferences(directory, {
      displayCurrency: 'USD',
      accountCurrencyOverrides: { 'actual-account-001': 'EUR' },
      exchangeRates: [{ fromCurrency: 'EUR', toCurrency: 'USD', rate: '1.08', effectiveDate: today, source: 'synthetic-test' }],
    });
    const classification = await app.inject({
      method: 'PUT', url: '/api/v1/wealth/accounts/actual-account-001/classification',
      payload: { classification: 'asset' },
    });
    expect(classification.statusCode).toBe(200);
    const summary = await app.inject({ method: 'GET', url: '/api/v1/wealth/summary' });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().data.status).toBe('available');
    expect(summary.json().data.actual.netWorthMinor).toBe(108_000);
    expect(summary.json().data.netWorthMinor).toBe(108_000);
  });

  it('normalizes native currency before considering an override', async () => {
    const { app, directory } = await createTestApp(createRepository([{ ...account, currencyCode: ' usd ' }]));
    await writeCurrencyPreferences(directory, {
      displayCurrency: 'USD',
      accountCurrencyOverrides: { 'actual-account-001': 'EUR' },
      exchangeRates: [],
    });
    const classification = await app.inject({
      method: 'PUT', url: '/api/v1/wealth/accounts/actual-account-001/classification',
      payload: { classification: 'asset' },
    });
    expect(classification.statusCode).toBe(200);
    const summary = await app.inject({ method: 'GET', url: '/api/v1/wealth/summary' });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().data.status).toBe('available');
    expect(summary.json().data.actual.netWorthMinor).toBe(100_000);
  });

  it('does not publish an Actual subtotal when account coverage is incomplete', async () => {
    const accounts: readonly BudgetAccount[] = [
      { ...account, currencyCode: 'EUR' },
      { id: 'actual-account-002', name: 'Cuenta sin clasificar', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 75_000 },
    ];
    const { app } = await createTestApp(createRepository(accounts));
    const classification = await app.inject({
      method: 'PUT', url: '/api/v1/wealth/accounts/actual-account-001/classification',
      payload: { classification: 'asset' },
    });
    expect(classification.statusCode).toBe(200);
    const summary = await app.inject({ method: 'GET', url: '/api/v1/wealth/summary' });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().data.status).toBe('incomplete');
    expect(summary.json().data.netWorthMinor).toBeNull();
    expect(summary.json().data.actual.netWorthMinor).toBeNull();
    expect(summary.json().data.coverage.unclassifiedAccountIds).toContain('actual-account-002');
  });
});
