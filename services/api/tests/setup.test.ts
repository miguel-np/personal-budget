import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BudgetAccount, BudgetCategory, BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import { buildApp } from '../src/app.js';
import type { ActiveBudgetMetadata } from '../src/setup-routes.js';
import type { AppConfig } from '../src/config.js';

const accounts: readonly BudgetAccount[] = [
  { id: 'account-eur', name: 'Cuenta EUR', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 120_000 },
  { id: 'account-unknown', name: 'Cuenta sin divisa', currencyCode: null, closed: false, offBudget: false, currentBalanceMinor: null },
  { id: 'account-closed', name: 'Cuenta cerrada', currencyCode: null, closed: true, offBudget: false, currentBalanceMinor: null },
];
const categories: readonly BudgetCategory[] = [
  { id: 'salary', name: 'Salario', groupId: 'income', isIncome: true },
  { id: 'food', name: 'Alimentación', groupId: 'expenses', isIncome: false },
];
const transactions: readonly BudgetTransaction[] = [
  { id: 'income', account: 'account-eur', currencyCode: 'EUR', date: '2026-10-01', amount: 200_000, category: 'salary' },
  { id: 'expense', account: 'account-eur', currencyCode: 'EUR', date: '2026-10-02', amount: -10_000, category: 'food' },
  { id: 'transfer', account: 'account-eur', currencyCode: 'EUR', date: '2026-10-02', amount: -20_000, transfer_id: 'pair' },
  { id: 'unknown-currency', account: 'account-unknown', currencyCode: null, date: '2026-10-03', amount: -5_000 },
  {
    id: 'split-parent', account: 'account-eur', currencyCode: 'EUR', date: '2026-10-04', amount: -7_000,
    is_parent: true,
    subtransactions: [
      { id: 'split-food', account: 'account-eur', currencyCode: 'EUR', date: '2026-10-04', amount: -4_000, category: 'food', is_child: true, parent_id: 'split-parent' },
      { id: 'split-uncategorized', account: 'account-eur', currencyCode: 'EUR', date: '2026-10-04', amount: -3_000, is_child: true, parent_id: 'split-parent' },
    ],
  },
];

const config: AppConfig = {
  environment: 'test', host: '127.0.0.1', port: 3000, apiMaxInFlightRequests: 96, logLevel: 'silent',
  actualServerURL: 'http://127.0.0.1:5006', actualDataDir: './.local/setup-api-tests',
  ollamaBaseURL: 'http://127.0.0.1:11434', aiEnabled: false, aiCategoryClassificationEnabled: false,
  aiCategoryClassificationIncludePayee: true, ollamaTimeoutMs: 120_000, aiMaxContextChars: 4_000,
  webSearchEnabled: false, webSearchBaseURL: 'http://127.0.0.1:8080', webSearchTimeoutMs: 8_000,
  webSearchMaxResults: 5, webSearchMaxQueryChars: 300, webSearchMaxResponseBytes: 131_072,
  budgetCurrency: 'EUR', allowedOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
};
const openApps: Array<{ close: () => Promise<void> }> = [];
const temporaryDirectories: string[] = [];

function createRepository(): BudgetRepository {
  return {
    isConfigured: true,
    listAccounts: vi.fn(async () => accounts),
    listCategories: vi.fn(async () => categories),
    listTransactions: vi.fn(async (accountId: string) => transactions.filter((entry) => entry.account === accountId)),
  };
}

async function createApp(
  actualDataDir = config.actualDataDir,
  activeBudgetMetadata?: () => Promise<ActiveBudgetMetadata>,
) {
  const app = await buildApp({
    repository: createRepository(),
    config: { ...config, actualDataDir },
    logger: false,
    ...(activeBudgetMetadata ? { activeBudgetMetadata } : {}),
  });
  openApps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

describe('guided setup API', () => {
  it('returns only safe active-budget metadata and explicitly marks import history unavailable', async () => {
    const metadata: ActiveBudgetMetadata = {
      activeBudgetName: 'Presupuesto sintético',
      budgetNameAvailable: true,
      actualDefaultCurrencyCode: 'EUR',
      serverVersion: '26.12.0',
      lastSuccessfulSyncAt: '2026-12-08T17:00:00.000Z',
    };
    const app = await createApp(undefined, async () => metadata);
    const response = await app.inject({ method: 'GET', url: '/api/v1/setup' });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ ...metadata, importHistoryStatus: 'not_recorded' });
    expect(response.json().data).not.toHaveProperty('budgetId');
    expect(response.json().data).not.toHaveProperty('cloudFileId');
    expect(response.json().data).not.toHaveProperty('groupId');
  });

  it('does not invent a budget identity when provider metadata is unavailable', async () => {
    const app = await createApp();
    const response = await app.inject({ method: 'GET', url: '/api/v1/setup' });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      activeBudgetName: null,
      budgetNameAvailable: false,
      actualDefaultCurrencyCode: null,
      lastSuccessfulSyncAt: null,
      importHistoryStatus: 'not_recorded',
    });
  });

  it('reports observed coverage without certifying completeness or double-counting split parents', async () => {
    const app = await createApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/reports/summary?startDate=2026-10-01&endDate=2026-10-31',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.coverage).toEqual({
      period: {
        startDate: '2026-10-01', endDate: '2026-10-31',
        temporalStatus: 'ended', completeness: 'not_verified',
      },
      accounts: {
        totalCount: 3, openCount: 2, closedCount: 1, includedCount: 2,
        excludedOpenCount: 0, unknownCurrencyCount: 1,
      },
      transactions: {
        observedCount: 6,
        oldestObservedDate: '2026-10-01',
        newestObservedDate: '2026-10-04',
        uncategorizedCount: 2,
        unknownCurrencyCount: 1,
        unconvertedCount: 1,
        excludedTransferCount: 1,
      },
      importHistoryStatus: 'not_recorded',
    });
  });

  it('adds defaults to legacy preferences and preserves new fields when an older UI updates theme or locale', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-setup-preferences-'));
    temporaryDirectories.push(directory);
    const path = join(directory, 'app-preferences.json');
    await writeFile(path, JSON.stringify({ theme: 'dark', locale: 'en-GB' }) + '\n', { mode: 0o600 });
    const app = await createApp(directory);
    const initial = await app.inject({ method: 'GET', url: '/api/v1/preferences/app' });
    expect(initial.statusCode).toBe(200);
    expect(initial.json().data).toEqual({
      theme: 'dark', locale: 'en-GB', setupCompleted: false, analysisHistoryMonths: 12,
    });

    await writeFile(path, JSON.stringify({
      theme: 'dark', locale: 'en-GB', setupCompleted: true, analysisHistoryMonths: 24,
    }) + '\n', { mode: 0o600 });
    const updated = await app.inject({
      method: 'PUT', url: '/api/v1/preferences/app',
      payload: { theme: 'light', locale: 'es-ES' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data).toEqual({
      theme: 'light', locale: 'es-ES', setupCompleted: true, analysisHistoryMonths: 24,
    });
    const persisted = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    expect(persisted).toMatchObject({ setupCompleted: true, analysisHistoryMonths: 24 });
  });
});
