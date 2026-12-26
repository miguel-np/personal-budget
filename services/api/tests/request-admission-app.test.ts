import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BudgetRepositoryError } from '@personal-budget/finance-core';
import type { BudgetAccount, BudgetCategory, BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import type { BudgetContextManager } from '../src/budget-context.js';

const accounts: readonly BudgetAccount[] = [
  { id: 'account-1', name: 'Synthetic account', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 200_000 },
];
const categories: readonly BudgetCategory[] = [
  { id: 'salary', name: 'Synthetic income', groupId: 'income', isIncome: true },
  { id: 'food', name: 'Synthetic expense', groupId: 'expenses', isIncome: false },
];
const transactions: readonly BudgetTransaction[] = [
  { id: 'income-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-01', amount: 200_000, category: 'salary' },
  { id: 'expense-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-02', amount: -10_000, category: 'food' },
];
const config: AppConfig = {
  environment: 'test',
  host: '127.0.0.1',
  port: 3000,
  apiMaxInFlightRequests: 96,
  logLevel: 'silent',
  actualServerURL: 'http://127.0.0.1:5006',
  actualDataDir: './.local/api-admission-test',
  ollamaBaseURL: 'http://127.0.0.1:11434',
  aiEnabled: false,
  aiCategoryClassificationEnabled: false,
  aiCategoryClassificationIncludePayee: false,
  ollamaTimeoutMs: 120_000,
  aiMaxContextChars: 4_000,
  webSearchEnabled: false,
  webSearchBaseURL: 'http://127.0.0.1:8080',
  webSearchTimeoutMs: 8_000,
  webSearchMaxResults: 5,
  webSearchMaxQueryChars: 300,
  webSearchMaxResponseBytes: 131_072,
  budgetCurrency: 'EUR',
  allowedOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
};
const openApps: Array<{ close: () => Promise<void> }> = [];
const temporaryDirectories: string[] = [];

function createRepository(overrides: Partial<BudgetRepository> = {}): BudgetRepository {
  return {
    isConfigured: true,
    listAccounts: vi.fn(async () => accounts),
    listCategories: vi.fn(async () => categories),
    listTransactions: vi.fn(async () => transactions),
    ...overrides,
  };
}

async function createTestApp(repository: BudgetRepository, maxInFlight = 96) {
  const directory = await mkdtemp(join(tmpdir(), 'personal-budget-admission-app-'));
  temporaryDirectories.push(directory);
  const app = await buildApp({
    repository,
    config: { ...config, actualDataDir: directory, apiMaxInFlightRequests: maxInFlight },
    logger: false,
  });
  openApps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

describe('global API request admission', () => {
  it('rejects excess in-flight requests on normal and unknown routes, validates origin first, and preserves health', async () => {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((resolve) => { releaseProvider = resolve; });
    const repository = createRepository({
      listTransactions: vi.fn(async () => {
        markStarted();
        await providerGate;
        return transactions;
      }),
    });
    const app = await createTestApp(repository, 1);
    const url = '/api/v1/reports/summary?startDate=2026-10-01&endDate=2026-10-31';
    const admittedRequest = app.inject({ method: 'GET', url });
    try {
      await started;

      const overloaded = await app.inject({ method: 'GET', url });
      expect(overloaded.statusCode).toBe(503);
      expect(overloaded.headers['retry-after']).toBe('1');
      expect(overloaded.json().error.code).toBe('API_OVERLOADED');
      expect(repository.listTransactions).toHaveBeenCalledTimes(1);

      const unknownRoute = await app.inject({ method: 'GET', url: '/api/v1/unknown-route' });
      expect(unknownRoute.statusCode).toBe(503);
      expect(unknownRoute.json().error.code).toBe('API_OVERLOADED');

      const rejectedOrigin = await app.inject({
        method: 'GET',
        url,
        headers: { origin: 'https://untrusted.example' },
      });
      expect(rejectedOrigin.statusCode).toBe(403);
      expect(rejectedOrigin.json().error.code).toBe('ORIGIN_NOT_ALLOWED');

      const health = await app.inject({ method: 'GET', url: '/health' });
      const readiness = await app.inject({ method: 'GET', url: '/ready' });
      expect(health.statusCode).toBe(200);
      expect(readiness.statusCode).toBe(200);
    } finally {
      releaseProvider();
    }

    expect((await admittedRequest).statusCode).toBe(200);
    const recovered = await app.inject({ method: 'GET', url });
    expect(recovered.statusCode).toBe(200);
    expect(repository.listTransactions).toHaveBeenCalledTimes(2);
  });

  it('releases global capacity after a route failure', async () => {
    let calls = 0;
    const repository = createRepository({
      listTransactions: vi.fn(async () => {
        calls += 1;
        if (calls === 1) throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'synthetic provider failure');
        return transactions;
      }),
    });
    const app = await createTestApp(repository, 1);
    const url = '/api/v1/reports/summary?startDate=2026-10-01&endDate=2026-10-31';

    const failed = await app.inject({ method: 'GET', url });
    expect(failed.statusCode).toBeGreaterThanOrEqual(500);
    expect(failed.body).not.toContain('synthetic provider failure');

    const recovered = await app.inject({ method: 'GET', url });
    expect(recovered.statusCode).toBe(200);
    expect(calls).toBe(2);
  });

  it('waits for setup to finish before admitting concurrent financial reads', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-setup-admission-'));
    temporaryDirectories.push(directory);
    let started!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const repository = createRepository();
    const app = await buildApp({
      repository, config: { ...config, actualDataDir: directory }, logger: false,
      activeBudgetMetadata: async () => {
        started();
        await gate;
        return { activeBudgetName: null, budgetNameAvailable: false, actualDefaultCurrencyCode: null, serverVersion: null, lastSuccessfulSyncAt: null };
      },
    });
    openApps.push(app);
    const setup = app.inject({ method: 'GET', url: '/api/v1/setup' });
    await entered;
    const read = app.inject({ method: 'GET', url: '/api/v1/accounts' }).then((response) => response);
    await new Promise((resolve) => setImmediate(resolve));
    expect(repository.listAccounts).not.toHaveBeenCalled();
    release();
    expect((await setup).statusCode).toBe(200);
    expect((await read).statusCode).toBe(200);
  });
});

it('backup inventory retains the app budget/pending gate and no capability is never presented as empty', async () => {
  const repository = createRepository();
  const directory = await mkdtemp(join(tmpdir(), 'personal-budget-backup-admission-'));
  temporaryDirectories.push(directory);
  let selected = false;
  let pending = true;
  const budgetContext = {
    get hasActiveBudget() { return selected; },
    getActiveBudgetKey: () => selected ? 'a'.repeat(64) : null,
    getActivationRevision: () => 1,
    firstBudgetCreationPending: async () => pending,
  } as unknown as BudgetContextManager;
  const reader = vi.fn(async () => ({
    availability: 'unavailable' as const, complete: false, totalRecognized: null, otherCandidateCount: null, entries: [],
    key: 'unknown' as const, operation: 'not_available_from_web' as const,
  }));
  const app = await buildApp({ repository, config: { ...config, actualDataDir: directory }, logger: false, budgetContext, backupInventory: reader });
  openApps.push(app);
  const url = '/api/v1/backups/status';
  expect((await app.inject({ url })).json().error.code).toBe('BUDGET_NOT_SELECTED');
  selected = true;
  expect((await app.inject({ url })).json().error.code).toBe('NOT_CONFIGURED');
  expect(reader).not.toHaveBeenCalled();
  pending = false;
  expect((await app.inject({ url })).json().data).toMatchObject({ availability: 'unavailable', totalRecognized: null });
  expect(reader).toHaveBeenCalledTimes(1);
});
