import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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

async function fixture(options: { root?: string; active?: 'a' | 'b'; extraAccount?: boolean } = {}) {
  const root = options.root ?? await mkdtemp(join(tmpdir(), 'pb-sharing-context-'));
  let failBudgetB = false;
  const listCategories = vi.fn(async () => structuredClone(categories));
  const listTransactions = vi.fn<(budgetId?: string) => Promise<typeof transactions>>(async () => structuredClone(transactions));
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
      async listAccounts() { return structuredClone(options.extraAccount ? [...accounts, { ...accounts[0]!, id: 'account-2', name: 'Synthetic account B' }] : accounts); },
      listCategories,
      listTransactions: () => listTransactions(budgetId),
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
  const registry = new AiProviderRegistry([provider]);
  const resolveProvider = vi.spyOn(registry, 'getForTask');
  const app = await buildApp({
    repository: manager.repository,
    config: { ...config, openAiApiKey: 'demo-key', get actualDataDir() { return manager.getStateDirectory(); } },
    budgetContext: manager,
    aiProviderRegistry: registry,
    logger: false,
  }).catch(async (error: unknown) => {
    try { await manager.close(); }
    finally { await rm(root, { force: true, recursive: true }); }
    throw error;
  });
  const cleanup = async (keepRoot = false) => {
    try { await app.close(); }
    finally {
      try { await manager.close(); }
      finally { if (!keepRoot) await rm(root, { force: true, recursive: true }); }
    }
  };
  try {
    const inventory = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
    expect(inventory.statusCode).toBe(200);
    const [a, b] = inventory.json().data.map((entry: { key: string }) => entry.key);
    const switchTo = (key: string) => app.inject({ method: 'POST', url: '/api/v1/budgets/active', payload: { key } });
    expect((await switchTo(options.active === 'b' ? b : a)).statusCode).toBe(200);
    const post = (body: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/sharing', payload: body });
    const postLocal = (body: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/apply-plan', payload: body });
    const selectScope = (accountIds: string[]) => app.inject({ method: 'PUT', url: '/api/v1/preferences/accounts', payload: { mode: 'selected', accountIds } });
    return { root, a, b, post, postLocal, switchTo, selectScope, invalidateScope: () => writeFile(join(manager.getStateDirectory(), 'account-scope-preferences.json'), '{'), wire, resolveProvider, listCategories, listTransactions, cleanup,
      revision: () => manager.getActivationRevision(), failSwitchToB: () => { failBudgetB = true; } };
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

it.each(['totals', 'reduced', 'custom'])('requires a new %s disclosure review after an effective scope change even with identical selected content', async mode => {
  const f = await fixture({ extraAccount: true });
  try {
    const query = { ...payload, mode };
    const preview = async () => {
      const response = await f.post(query);
      expect(response.statusCode).toBe(200);
      return response.json();
    };
    const approve = (confirmationId: string) => f.post({ ...query, confirmationId, confirmed: true });
    const first = await preview();
    // The chosen account remains allowed; the effective global scope changed.
    expect((await f.selectScope(['account-1', 'account-2'])).statusCode).toBe(200);
    const selectedMode = await preview();
    expect(selectedMode.input).toBe(first.input);
    expect((await approve(first.confirmationId)).statusCode).toBe(409);
    expect(f.wire).not.toHaveBeenCalled();
    expect((await f.selectScope(['account-1'])).statusCode).toBe(200);
    const narrower = await preview();
    expect(narrower.input).toBe(selectedMode.input);
    expect((await approve(selectedMode.confirmationId)).statusCode).toBe(409);
    expect(f.wire).not.toHaveBeenCalled();
    expect((await approve(narrower.confirmationId)).statusCode).toBe(200);
    expect(f.wire).toHaveBeenCalledOnce();
    const [url, options] = f.wire.mock.calls[0]!;
    expect(url).toBe(narrower.destination);
    expect(JSON.parse(String(options?.body))).toEqual({
      input: narrower.input, model: payload.model, instructions: narrower.instructions,
      max_output_tokens: 512, stream: false, store: false,
    });
  } finally { await f.cleanup(); }
});

it('treats a reordered but identical effective account scope as the same disclosure context', async () => {
  const f = await fixture({ extraAccount: true });
  try {
    const query = { ...payload, mode: 'totals' };
    expect((await f.selectScope(['account-1', 'account-2'])).statusCode).toBe(200);
    const reviewed = await f.post(query);
    expect(reviewed.statusCode).toBe(200);
    expect((await f.selectScope(['account-2', 'account-1'])).statusCode).toBe(200);
    expect((await f.post({ ...query, confirmationId: reviewed.json().confirmationId, confirmed: true })).statusCode).toBe(200);
    expect(f.wire).toHaveBeenCalledOnce();
  } finally { await f.cleanup(); }
});

it('never sends a reviewed selection when the chosen account is no longer in scope', async () => {
  const f = await fixture({ extraAccount: true });
  try {
    const query = { ...payload, mode: 'custom' };
    const reviewed = await f.post(query);
    expect(reviewed.statusCode).toBe(200);
    expect((await f.selectScope(['account-2'])).statusCode).toBe(200);
    expect((await f.post({ ...query, confirmationId: reviewed.json().confirmationId, confirmed: true })).statusCode).toBe(400);
    expect(f.wire).not.toHaveBeenCalled();
  } finally { await f.cleanup(); }
});

it('never sends a reviewed financial selection when its current scope cannot be read', async () => {
  const f = await fixture();
  try {
    const query = { ...payload, mode: 'totals' };
    const reviewed = await f.post(query);
    expect(reviewed.statusCode).toBe(200);
    await f.invalidateScope();
    const response = await f.post({ ...query, confirmationId: reviewed.json().confirmationId, confirmed: true });
    expect(response.statusCode).toBe(503);
    expect(f.wire).not.toHaveBeenCalled();
  } finally { await f.cleanup(); }
});

it('keeps manual-text review independent of the financial account scope', async () => {
  const f = await fixture({ extraAccount: true });
  try {
    const query = { ...payload, mode: 'manual', question: 'Texto personal sintético' };
    const reviewed = await f.post(query);
    expect(reviewed.statusCode).toBe(200);
    expect((await f.selectScope(['account-2'])).statusCode).toBe(200);
    f.listCategories.mockClear(); f.listTransactions.mockClear();
    expect((await f.post({ ...query, confirmationId: reviewed.json().confirmationId, confirmed: true })).statusCode).toBe(200);
    expect(f.wire).toHaveBeenCalledOnce();
    expect(f.listCategories).not.toHaveBeenCalled();
    expect(f.listTransactions).not.toHaveBeenCalled();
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

const localPlan = {
  plan: { version: 1, operations: ['summary'] },
  startDate: '2026-10-01', endDate: '2026-10-31',
  previousStartDate: '2026-09-01', previousEndDate: '2026-09-30',
};

it.each([false, true])('rejects a local review after changing cloned budgets (returned: %s)', async returned => {
  const f = await fixture();
  try {
    const preview = async () => {
      const response = await f.postLocal({ ...localPlan, confirmed: false });
      expect(response.statusCode).toBe(200);
      return response.json().localPreview;
    };
    const startRevision = f.revision();
    const initial = await preview();
    expect((await f.switchTo(f.b)).statusCode).toBe(200);
    if (returned) expect((await f.switchTo(f.a)).statusCode).toBe(200);
    expect(f.revision()).toBe(startRevision + (returned ? 2 : 1));
    const current = await preview();
    expect(current.accountScope).toEqual(initial.accountScope);
    expect(current.currency).toEqual(initial.currency);
    f.listCategories.mockClear(); f.listTransactions.mockClear();
    const rejected = await f.postLocal({ ...localPlan, confirmed: true, revision: initial.revision });
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toEqual({ error: { code: 'ANALYSIS_SCOPE_CHANGED' } });
    expect(f.listCategories).not.toHaveBeenCalled();
    expect(f.listTransactions).not.toHaveBeenCalled();
    expect(f.wire).not.toHaveBeenCalled();
    expect(current.revision).not.toBe(initial.revision);
    const confirmed = await f.postLocal({ ...localPlan, confirmed: true, revision: current.revision });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.evidence.metrics).toMatchObject([{ operation: 'summary' }]);
    expect(f.listCategories).toHaveBeenCalledOnce();
    expect(f.listTransactions).toHaveBeenCalledExactlyOnceWith(returned ? budgets[0].syncId : budgets[1].syncId);
    expect(f.resolveProvider).not.toHaveBeenCalled();
    expect(f.wire).not.toHaveBeenCalled();
  } finally { await f.cleanup(); }
});

it('keeps a local review valid after a same-budget selection or failed switch', async () => {
  const f = await fixture();
  try {
    const response = await f.postLocal({ ...localPlan, confirmed: false });
    expect(response.statusCode).toBe(200);
    const initial = response.json().localPreview;
    const startRevision = f.revision();
    expect((await f.switchTo(f.a)).statusCode).toBe(200);
    f.failSwitchToB();
    expect((await f.switchTo(f.b)).statusCode).toBe(503);
    expect(f.revision()).toBe(startRevision);
    const confirmed = await f.postLocal({ ...localPlan, confirmed: true, revision: initial.revision });
    expect(confirmed.statusCode).toBe(200);
    expect(f.resolveProvider).not.toHaveBeenCalled();
    expect(f.wire).not.toHaveBeenCalled();
  } finally { await f.cleanup(); }
});


it.each(['a', 'b'] as const)('rejects a local review after recreating the app and selecting clone %s', async active => {
  const first = await fixture();
  let firstClosed = false;
  let restarted: Awaited<ReturnType<typeof fixture>> | undefined;
  try {
    const response = await first.postLocal({ ...localPlan, confirmed: false });
    expect(response.statusCode).toBe(200);
    const previous = response.json().localPreview;
    expect(first.revision()).toBe(1);
    await first.cleanup(true);
    firstClosed = true;
    restarted = await fixture({ root: first.root, active });
    expect(restarted.revision()).toBe(1);
    const review = await restarted.postLocal({ ...localPlan, confirmed: false });
    expect(review.statusCode).toBe(200);
    const current = review.json().localPreview;
    expect(current.accountScope).toEqual(previous.accountScope);
    expect(current.currency).toEqual(previous.currency);
    restarted.listCategories.mockClear(); restarted.listTransactions.mockClear();
    const rejected = await restarted.postLocal({ ...localPlan, confirmed: true, revision: previous.revision });
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toEqual({ error: { code: 'ANALYSIS_SCOPE_CHANGED' } });
    expect(restarted.listCategories).not.toHaveBeenCalled();
    expect(restarted.listTransactions).not.toHaveBeenCalled();
    expect(restarted.resolveProvider).not.toHaveBeenCalled();
    expect(restarted.wire).not.toHaveBeenCalled();
    expect(current.revision).not.toBe(previous.revision);
    const repeat = await restarted.postLocal({ ...localPlan, confirmed: false });
    expect(repeat.json().localPreview.revision).toBe(current.revision);
    const confirmed = await restarted.postLocal({ ...localPlan, confirmed: true, revision: current.revision });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.evidence.metrics).toMatchObject([{ operation: 'summary' }]);
    expect(restarted.listTransactions).toHaveBeenCalledExactlyOnceWith(active === 'a' ? budgets[0].syncId : budgets[1].syncId);
    expect(restarted.resolveProvider).not.toHaveBeenCalled();
    expect(restarted.wire).not.toHaveBeenCalled();
  } finally {
    if (restarted) await restarted.cleanup();
    else if (!firstClosed) await first.cleanup();
    else await rm(first.root, { recursive: true, force: true });
  }
});
