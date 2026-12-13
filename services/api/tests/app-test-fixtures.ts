import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { vi } from 'vitest';
import type { BudgetAccount, BudgetCategory, BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import type { WebSearchProvider } from '../src/web-search.js';
import type { AiProviderRegistry } from '../src/ai-provider-registry.js';

export const accounts: readonly BudgetAccount[] = [
  { id: 'account-1', name: 'Cuenta corriente', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 200_000 },
];
export const categories: readonly BudgetCategory[] = [
  { id: 'salary', name: 'Salario', groupId: 'income', isIncome: true },
  { id: 'food', name: 'Alimentación', groupId: 'spend', isIncome: false },
];
export const transactions: readonly BudgetTransaction[] = [
  { id: 'income-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-01', amount: 200_000, category: 'salary' },
  { id: 'expense-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-02', amount: -10_000, category: 'food' },
  { id: 'transfer-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-02', amount: -50_000, transfer_id: 'transfer-pair' },
];

export function createRepository(overrides: Partial<BudgetRepository> = {}): BudgetRepository {
  return {
    isConfigured: true,
    listAccounts: vi.fn(async () => accounts),
    listCategories: vi.fn(async () => categories),
    listTransactions: vi.fn(async () => transactions),
    ...overrides,
  };
}

export const config: AppConfig = {
  environment: 'test', host: '127.0.0.1', port: 3000, apiMaxInFlightRequests: 96, logLevel: 'silent',
  actualServerURL: 'http://127.0.0.1:5006', actualDataDir: './.local/actual-api',
  ollamaBaseURL: 'http://127.0.0.1:11434', aiEnabled: false, aiCategoryClassificationEnabled: false, aiCategoryClassificationIncludePayee: true, ollamaTimeoutMs: 120_000, aiMaxContextChars: 4_000, openAiMaxRequestsPerMinute: 10,
  webSearchEnabled: false, webSearchBaseURL: 'http://127.0.0.1:8080', webSearchTimeoutMs: 8_000,
  webSearchMaxResults: 5, webSearchMaxQueryChars: 300, webSearchMaxResponseBytes: 131_072,
  budgetCurrency: 'EUR', allowedOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
};
export const openApps: Array<{ close: () => Promise<void> }> = [];
export const temporaryDirectories: string[] = [];

export async function createOllamaFixture(chatStatus = 200, narrative = 'Los gastos parecen estables.') {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/api/tags') {
      response.writeHead(200);
      response.end(JSON.stringify({ models: [{ name: 'synthetic-model' }] }));
      return;
    }
    if (request.url === '/api/chat') {
      response.writeHead(chatStatus);
      response.end(JSON.stringify(chatStatus >= 200 && chatStatus < 300
        ? { message: { content: narrative } }
        : { error: 'synthetic upstream failure' }));
      return;
    }
    response.writeHead(404);
    response.end('{}');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not bind synthetic Ollama server.');
  return {
    url: `http://127.0.0.1:${(address as AddressInfo).port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

export async function cleanupTestApps() {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
}

export async function createTestApp(
  repository: BudgetRepository = createRepository(),
  appConfig: AppConfig = config,
  webSearchProvider?: WebSearchProvider,
  aiProviderRegistry?: AiProviderRegistry,
) {
  const usesSharedDefaultStateDirectory = appConfig.actualDataDir === config.actualDataDir;
  const testStateDirectory = usesSharedDefaultStateDirectory
    ? await mkdtemp(join(tmpdir(), 'personal-budget-api-test-'))
    : undefined;
  if (testStateDirectory) temporaryDirectories.push(testStateDirectory);
  const isolatedConfig: AppConfig = testStateDirectory
    ? { ...appConfig, actualDataDir: testStateDirectory, actualCacheDir: testStateDirectory, appStateDir: testStateDirectory }
    : appConfig;
  const app = await buildApp({
    repository, config: isolatedConfig, logger: false,
    ...(webSearchProvider ? { webSearchProvider } : {}),
    ...(aiProviderRegistry ? { aiProviderRegistry } : {}),
  });
  openApps.push(app);
  return app;
}

