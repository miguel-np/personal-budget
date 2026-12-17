import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { conformanceFixture } from '@personal-budget/finance-core';
import type { BudgetRepository } from '@personal-budget/finance-core';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import { projectLocalSummaryEvidence } from '../src/local-summary-evidence.js';

const config: AppConfig = {
  environment: 'test',
  host: '127.0.0.1',
  port: 3000,
  apiMaxInFlightRequests: 96,
  logLevel: 'silent',
  actualServerURL: 'http://127.0.0.1:5006',
  actualDataDir: './.local/financial-contract-tests',
  ollamaBaseURL: 'http://127.0.0.1:11434',
  aiEnabled: false,
  aiCategoryClassificationEnabled: false,
  aiCategoryClassificationIncludePayee: true,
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

function createConformanceRepository(): BudgetRepository {
  return {
    isConfigured: true,
    listAccounts: async () => conformanceFixture.accounts,
    listCategories: async () => conformanceFixture.categories,
    listTransactions: async (accountId, startDate, endDate) => conformanceFixture.transactions.filter((transaction) =>
      transaction.account === accountId && transaction.date >= startDate && transaction.date <= endDate),
  };
}

describe('financial contract integration', () => {
  let directory: string | undefined;
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it('preserves the shared provider fixture invariants in the public report contract', async () => {
    directory = await mkdtemp(join(tmpdir(), 'personal-budget-financial-contract-'));
    app = await buildApp({
      repository: createConformanceRepository(),
      config: { ...config, actualDataDir: directory },
      logger: false,
    });

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/reports/summary?startDate=2026-10-01&endDate=2026-10-31',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      currency: 'EUR',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      incomeMinor: 250_000,
      expenseMinor: 11_233,
      savingsMinor: 238_767,
      excludedTransferCount: 2,
      transactionCount: 4,
      accountScope: { mode: 'all' },
    });
    expect(response.json().data.expensesByCategory).toEqual([
      { categoryId: 'food', categoryName: 'Alimentación', amountMinor: 11_233, transactionCount: 3 },
    ]);

    const report = response.json().data;
    expect(projectLocalSummaryEvidence(report, report.coverage.period)).toStrictEqual({
      schemaVersion: 1,
      kind: 'observed-financial-summary',
      classification: 'financial',
      origin: 'finance-core',
      lineage: ['actual-budget', 'finance-core'],
      period: {
        startDate: '2026-10-01', endDate: '2026-10-31',
        temporalStatus: '2026-10-31' >= new Date().toISOString().slice(0, 10) ? 'open' : 'ended',
        completeness: 'not_verified',
      },
      currency: 'EUR',
      unit: 'minor',
      coverage: { nonTransferCount: 4, unconvertedCount: 0, excludedTransferCount: 2 },
      amounts: { state: 'observed', incomeMinor: 250_000, expenseMinor: 11_233, savingsMinor: 238_767 },
    });
  });
});
