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

function civilDateAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

async function addNativeValuation(
  app: Awaited<ReturnType<typeof createTestApp>>['app'],
  currency: string,
  amountMinor: number,
  kind: 'cash_external' | 'loan' = 'cash_external',
  valuedAt = civilDateAgo(1),
): Promise<string> {
  const created = await app.inject({ method: 'POST', url: '/api/v1/wealth/assets',
    payload: { name: 'Valoración sintética ' + currency, kind, currency, includeInNetWorth: true } });
  expect(created.statusCode).toBe(201);
  const id = created.json().data.id as string;
  const valuation = await app.inject({ method: 'POST', url: '/api/v1/wealth/assets/' + id + '/valuations',
    payload: { valuedAt, amountMinor, currency } });
  expect(valuation.statusCode).toBe(201);
  expect(valuation.json().data).toMatchObject({ amountMinor, currency, valuedAt });
  return id;
}

describe('wealth summary keeps valuation and Actual scales distinct', () => {
  it.each([
    ['JPY', 200000, 1250, 125000],
    ['KWD', 20000, 12345, 1235],
    ['EUR', 1000, 1234, 1234],
  ] as const)('consolidates Actual and native %s valuations in one scale', async (currency, actual, valuation, converted) => {
    const included = { ...account, currencyCode: currency, currentBalanceMinor: actual };
    const { app } = await createTestApp(createRepository([included, { ...included, id: 'outside-scope', currentBalanceMinor: 99999 }]));
    expect((await app.inject({ method: 'PUT', url: '/api/v1/preferences/currency',
      payload: { displayCurrency: currency, accountCurrencyOverrides: {}, exchangeRates: [] } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/preferences/accounts',
      payload: { mode: 'selected', accountIds: [included.id] } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/wealth/accounts/' + included.id + '/classification',
      payload: { classification: 'asset' } })).statusCode).toBe(200);
    const id = await addNativeValuation(app, currency, valuation);

    const summary = await app.inject({ method: 'GET', url: '/api/v1/wealth/summary' });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().data).toMatchObject({ currency, status: 'available', netWorthMinor: actual + converted,
      actual: { netWorthMinor: actual, accountCount: 1 }, external: { netWorthMinor: converted, assetsMinor: converted },
      liquidity: { cashLikeExternalMinor: converted }, coverage: { staleAssetIds: [], unclassifiedAccountIds: [] } });
    const asset = (await app.inject({ method: 'GET', url: '/api/v1/wealth' })).json().data.assets.find((item: { id: string }) => item.id === id);
    expect(asset.valuations[0]).toMatchObject({ amountMinor: valuation, currency });
  });

  it('uses the valuation date for direct and inverse FX and preserves liabilities', async () => {
    const { app } = await createTestApp(createRepository([{ ...account, currencyCode: 'EUR' }]));
    const at = civilDateAgo(2);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/preferences/currency', payload: {
      displayCurrency: 'EUR', accountCurrencyOverrides: {}, exchangeRates: [
        { fromCurrency: 'JPY', toCurrency: 'EUR', rate: '0.006', effectiveDate: at, source: 'manual' },
        { fromCurrency: 'JPY', toCurrency: 'EUR', rate: '0.009', effectiveDate: civilDateAgo(0), source: 'manual' },
        { fromCurrency: 'EUR', toCurrency: 'KWD', rate: '0.25', effectiveDate: at, source: 'manual' },
      ],
    } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/wealth/accounts/actual-account-001/classification',
      payload: { classification: 'asset' } })).statusCode).toBe(200);
    await addNativeValuation(app, 'JPY', 1250, 'cash_external', at);
    await addNativeValuation(app, 'KWD', 12345, 'loan', at);
    const summary = await app.inject({ method: 'GET', url: '/api/v1/wealth/summary' });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().data).toMatchObject({ status: 'available', netWorthMinor: 95812,
      actual: { netWorthMinor: 100000 }, external: { assetsMinor: 750, liabilitiesMinor: 4938, netWorthMinor: -4188 },
      liquidity: { cashLikeExternalMinor: 750 } });
  });

  it('abstains from unavailable or overflowing conversions without losing known liquidity or failing the route', async () => {
    const { app } = await createTestApp(createRepository([{ ...account, currencyCode: 'EUR' }]));
    const at = civilDateAgo(2);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/preferences/currency', payload: {
      displayCurrency: 'EUR', accountCurrencyOverrides: {}, exchangeRates: [
        { fromCurrency: 'JPY', toCurrency: 'EUR', rate: '1', effectiveDate: at, source: 'manual' },
        { fromCurrency: 'ZZZ', toCurrency: 'EUR', rate: '1', effectiveDate: at, source: 'manual' },
      ],
    } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/wealth/accounts/actual-account-001/classification',
      payload: { classification: 'asset' } })).statusCode).toBe(200);
    const unknown = await addNativeValuation(app, 'ZZZ', 100);
    const missingRate = await addNativeValuation(app, 'KWD', 12345);
    const overflowing = await addNativeValuation(app, 'JPY', Number.MAX_SAFE_INTEGER);
    await addNativeValuation(app, 'EUR', 3456);
    await addNativeValuation(app, 'EUR', 0);
    const summary = await app.inject({ method: 'GET', url: '/api/v1/wealth/summary' });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().data).toMatchObject({ status: 'incomplete', netWorthMinor: null,
      actual: { netWorthMinor: 100000 }, external: { assetsMinor: 3456, liabilitiesMinor: 0, netWorthMinor: 3456 },
      liquidity: { cashLikeExternalMinor: 3456 }, coverage: { staleAssetIds: [unknown, missingRate, overflowing], missingValuationIds: [] },
      warnings: [expect.stringContaining('3 elemento(s) externo(s)')] });
  });
});
