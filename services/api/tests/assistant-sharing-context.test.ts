import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActualBudgetAdapter } from '@personal-budget/actual-adapter';
import { expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import { BudgetContextManager } from '../src/budget-context.js';
import { buildApp } from '../src/app.js';
import { OpenAiResponsesProvider } from '../src/openai-provider.js';
import { accounts, categories, config, transactions } from './app-test-fixtures.js';

const budgets = [
  { cloudFileId: 'clone-a', syncId: 'synthetic-sync-a', name: 'Synthetic Budget A' },
  { cloudFileId: 'clone-b', syncId: 'synthetic-sync-b', name: 'Synthetic Budget B' },
] as const;

const payload = {
  provider: 'openai',
  model: 'demo-model',
  question: 'Analiza mis ingresos',
  accountIds: ['account-1'],
  startDate: '2026-10-01',
  endDate: '2026-10-31',
  fields: ['amount'],
  offset: 0,
  limit: 1,
};

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pb-sharing-context-'));
  let failBudgetB = false;
  const wire = vi.fn<typeof fetch>(async () =>
    Response.json({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'Listo' }] }],
    }),
  );
  const provider = new OpenAiResponsesProvider(
    { apiKey: 'demo-key', model: 'demo-model', maxContextChars: 4000, timeoutMs: 10000 },
    wire,
  );
  function fake(budgetId?: string): ActualBudgetAdapter {
    const active = budgets.find((item) => item.syncId === budgetId);
    return {
      isConfigured: Boolean(budgetId),
      async listLocalBudgets() { return budgets; },
      async getSetupInfo() {
        return {
          activeBudgetName: active?.name ?? null,
          budgetNameAvailable: !(failBudgetB && budgetId === budgets[1].syncId),
          actualDefaultCurrencyCode: 'EUR',
          serverVersion: '26.12.0',
          lastSuccessfulSyncAt: null,
        };
      },
      async listAccounts() { return structuredClone(accounts); },
      async listCategories() { return structuredClone(categories); },
      async listTransactions() { return structuredClone(transactions); },
      async close() {},
    } as unknown as ActualBudgetAdapter;
  }
  const manager = new BudgetContextManager({
    serverURL: config.actualServerURL,
    cacheDirectory: join(root, 'cache'),
    stateDirectory: join(root, 'state'),
    legacyStateDirectory: join(root, 'legacy'),
    createAdapter: fake,
  });
  const app = await buildApp({
    repository: manager.repository,
    config: { ...config, openAiApiKey: 'demo-key', get actualDataDir() { return manager.getStateDirectory(); } },
    budgetContext: manager,
    aiProviderRegistry: new AiProviderRegistry([provider]),
    logger: false,
  }).catch(async (error: unknown) => {
    try { await manager.close(); }
    finally { await rm(root, { force: true, recursive: true }); }
    throw error;
  });
  const cleanup = async () => {
    try { await app.close(); }
    finally {
      try { await manager.close(); }
      finally { await rm(root, { force: true, recursive: true }); }
    }
  };
  try {
    const inventory = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
    expect(inventory.statusCode).toBe(200);
    const [a, b] = inventory.json().data.map((entry: { key: string }) => entry.key);
    const switchTo = (key: string) => app.inject({ method: 'POST', url: '/api/v1/budgets/active', payload: { key } });
    expect((await switchTo(a)).statusCode).toBe(200);
    const post = (body: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/sharing', payload: body });
    return { a, b, post, switchTo, wire, cleanup, failSwitchToB: () => { failBudgetB = true; } };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

it.each(['totals', 'reduced', 'custom'])('rejects a reviewed %s disclosure after switching to an identical budget and returning', async (mode) => {
  const f = await fixture();
  try {
    const query = { ...payload, mode };
    const preview = async () => {
      const response = await f.post(query);
      expect(response.statusCode).toBe(200);
      return response.json();
    };
    const approve = (confirmationId: string) => f.post({ ...query, confirmationId, confirmed: true });
    const direct = await preview();
    const roundtrip = await preview();
    expect((await f.switchTo(f.b)).statusCode).toBe(200);
    const inB = await preview();
    expect(inB.input).toBe(direct.input);
    expect((await approve(direct.confirmationId)).statusCode).toBe(409);
    expect((await f.switchTo(f.a)).statusCode).toBe(200);
    const returned = await preview();
    expect(returned.input).toBe(roundtrip.input);
    expect((await approve(roundtrip.confirmationId)).statusCode).toBe(409);
    expect(f.wire).not.toHaveBeenCalled();
    expect((await approve(returned.confirmationId)).statusCode).toBe(200);
    expect(f.wire).toHaveBeenCalledOnce();
    const [url, options] = f.wire.mock.calls[0]!;
    expect(url).toBe(returned.destination);
    expect(JSON.parse(String(options?.body))).toEqual({
      input: returned.input,
      model: payload.model,
      instructions: returned.instructions,
      max_output_tokens: 512,
      stream: false,
      store: false,
    });
    expect(JSON.stringify(returned)).not.toContain(f.a);
    expect(JSON.stringify(returned)).not.toContain(f.b);
  } finally { await f.cleanup(); }
});

it('keeps an exact review valid when the selected budget remains unchanged', async () => {
  const f = await fixture();
  try {
    const query = { ...payload, mode: 'totals' };
    const preview = async () => {
      const response = await f.post(query);
      expect(response.statusCode).toBe(200);
      return response.json();
    };
    const approve = (confirmationId: string) => f.post({ ...query, confirmationId, confirmed: true });
    const unchanged = await preview();
    expect((await f.switchTo(f.a)).statusCode).toBe(200);
    expect((await approve(unchanged.confirmationId)).statusCode).toBe(200);
    const retained = await preview();
    f.failSwitchToB();
    expect((await f.switchTo(f.b)).statusCode).toBe(503);
    expect((await approve(retained.confirmationId)).statusCode).toBe(200);
    expect(f.wire).toHaveBeenCalledTimes(2);
  } finally { await f.cleanup(); }
});
