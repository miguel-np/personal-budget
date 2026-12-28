import { describe, expect, it, vi } from 'vitest';
import type { BudgetRepository } from '@personal-budget/finance-core';
import type { AppConfig } from '../src/config.js';
import type { BudgetContextManager } from '../src/budget-context.js';
import { buildApp } from '../src/app.js';

const config: AppConfig = {
  environment: 'test',
  host: '127.0.0.1',
  port: 3000,
  apiMaxInFlightRequests: 96,
  logLevel: 'silent',
  actualServerURL: 'http://127.0.0.1:5006',
  actualDataDir: './.local/budget-route-tests',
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
  allowedOrigins: ['http://127.0.0.1:5173'],
};

function repository(): BudgetRepository {
  return {
    isConfigured: true,
    listAccounts: vi.fn(async () => []),
    listCategories: vi.fn(async () => []),
    listTransactions: vi.fn(async () => []),
  } as unknown as BudgetRepository;
}

describe('local budget selection routes', () => {
  it('rate limits repeated local budget discovery requests', async () => {
    const budgetContext = {
      hasActiveBudget: false,
      firstBudgetCreationPending: vi.fn(async () => false),
      getActiveBudgetKey: vi.fn(() => null),
      getActivationRevision: vi.fn(() => 0),
      refreshBudgets: vi.fn(async () => [{ key: 'a'.repeat(64), name: 'Budget A', active: false }]),
      listBudgets: vi.fn(() => []),
      switchBudget: vi.fn(),
    } as unknown as BudgetContextManager;
    const app = await buildApp({ repository: repository(), config, budgetContext, logger: false });
    try {
      for (let index = 0; index < 60; index += 1) {
        const response = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
        expect(response.statusCode).toBe(200);
        expect(response.json().movementContext).toBeNull();
        expect(response.headers['cache-control']).toBe('no-store');
      }
      const limited = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
      expect(limited.statusCode).toBe(429);
      expect(limited.headers['retry-after']).toBeTruthy();
      expect(limited.json().error.code).toBe('BUDGET_LIST_RATE_LIMITED');
    } finally { await app.close(); }
  });

  it('rate limits budget switching and rejects unrelated financial routes while no budget is active', async () => {
    const key = 'b'.repeat(64);
    const budget = { key, name: 'Budget B', active: true };
    const budgetContext = {
      hasActiveBudget: false,
      firstBudgetCreationPending: vi.fn(async () => false),
      getActiveBudgetKey: vi.fn(() => null),
      getActivationRevision: vi.fn(() => 0),
      refreshBudgets: vi.fn(async () => [budget]),
      listBudgets: vi.fn(() => [budget]),
      switchBudget: vi.fn(async () => budget),
    } as unknown as BudgetContextManager;
    const app = await buildApp({ repository: repository(), config, budgetContext, logger: false });
    try {
      const financial = await app.inject({ method: 'GET', url: '/api/v1/accounts' });
      expect(financial.statusCode).toBe(503);
      expect(financial.json().error.code).toBe('BUDGET_NOT_SELECTED');
      const replay = await app.inject({ method: 'POST', url: '/api/v1/backups/restore/commit',
        payload: { expectedMovementContext: key, reviewToken: '11111111-1111-4111-8111-111111111111', confirmed: true } });
      expect(replay.statusCode).toBe(503);
      expect(replay.json().error.code).toBe('BUDGET_NOT_SELECTED');

      for (let index = 0; index < 5; index += 1) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/budgets/active',
          payload: { key },
        });
        expect(response.statusCode).toBe(200);
      }
      const limited = await app.inject({
        method: 'POST',
        url: '/api/v1/budgets/active',
        payload: { key },
      });
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error.code).toBe('BUDGET_SWITCH_RATE_LIMITED');
      expect(budgetContext.switchBudget).toHaveBeenCalledTimes(5);
    } finally { await app.close(); }
  });
});
