import { afterEach, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import type { AiProviderAdapter } from '../src/ai-provider.js';
import { runAnalysis } from '../src/analysis-runtime.js';
import type { AssistantRoutesDependencies } from '../src/assistant-routes.js';
import type { AccountScopePreference } from '../src/account-scope.js';
import { defaultCurrencyPreferences } from '../src/currency-preferences.js';
import { sanitizedErrorResponse } from '../src/api-errors.js';
import { accounts, categories, cleanupTestApps, config, createRepository, createTestApp, transactions } from './app-test-fixtures.js';

afterEach(async () => { vi.unstubAllGlobals(); await cleanupTestApps(); });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}
const allAccounts = [...accounts, { ...accounts[0]!, id: 'account-2', name: 'Synthetic second account' }];
const model = 'synthetic-local';
const query = { model, question: 'Analiza gastos sintéticos', startDate: '2026-10-01', endDate: '2026-10-31' };
type Stage = 'before-send' | 'after-answer';

function runtimeFixture(stage: Stage, initialScope: AccountScopePreference = { mode: 'selected', accountIds: ['account-1'] }) {
  const accountGate = deferred(), accountsEntered = deferred();
  let hold = false;
  let preference = initialScope;
  let currency = 'EUR';
  const sentEvidence: string[] = [];
  const generateText = vi.fn<AiProviderAdapter['generateText']>(async request => {
    const evidence = request.segments[1]?.content;
    if (evidence && stage === 'before-send') hold = true;
    await request.beforeLocalSend?.();
    if (!evidence) return { provider: 'ollama', model: request.model, text: '{"operations":["spending"]}' };
    sentEvidence.push(evidence);
    if (stage === 'after-answer') hold = true;
    return { provider: 'ollama', model: request.model, text: JSON.stringify({ references: [JSON.parse(evidence).metrics[0].evidenceId] }) };
  });
  const provider: AiProviderAdapter = {
    id: 'ollama', label: 'Synthetic', capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
    status: async () => ({ id: 'ollama', label: 'Synthetic', status: 'available', configured: true, models: [], capabilities: provider.capabilities }),
    generateText,
  };
  const listAccounts = vi.fn(async () => {
    if (hold) { hold = false; accountsEntered.resolve(); await accountGate.promise; }
    return allAccounts;
  });
  const accountScopePreference = vi.fn(async () => preference);
  const currencyPreferences = vi.fn(async () => defaultCurrencyPreferences(currency));
  const deps: AssistantRoutesDependencies = {
    config, repository: { listAccounts, listCategories: async () => categories },
    aiProviderRegistry: new AiProviderRegistry([provider]), budgetActivationRevision: () => 1,
    accountScopePreference, currencyPreferences,
    transactionsForAccounts: async () => transactions,
    webSearchProvider: { search: vi.fn(async () => { throw new Error('No external search'); }) },
    assertPeriod: vi.fn(), allowWebSearchRequest: () => false,
    reserveRemoteRequest: () => ({ allowed: false, retryAfterSeconds: 1 }), sanitizedErrorResponse,
  };
  return {
    deps, accountGate, accountsEntered, sentEvidence, generateText, listAccounts, accountScopePreference, currencyPreferences,
    setScope: (next: AccountScopePreference) => { preference = next; },
    setCurrency: (next: string) => { currency = next; },
  };
}

it.each(['before-send', 'after-answer'] as const)('rejects a scope revoked during the %s asynchronous accounts read', async stage => {
  const f = runtimeFixture(stage);
  const running = runAnalysis(query, f.deps, new AbortController().signal);
  try {
    await f.accountsEntered.promise;
    // The old implementation obtains preference and currency concurrently with the blocked account read.
    f.setScope({ mode: 'selected', accountIds: ['account-2'] });
    f.accountGate.resolve();
    await expect(running).rejects.toThrow();
    expect(f.sentEvidence).toHaveLength(stage === 'before-send' ? 0 : 1);
  } finally { f.accountGate.resolve(); await running.catch(() => undefined); }
});

it('does not send evidence denominated in a currency changed while refreshing accounts', async () => {
  const f = runtimeFixture('before-send');
  const running = runAnalysis(query, f.deps, new AbortController().signal);
  try {
    await f.accountsEntered.promise;
    f.setCurrency('USD');
    f.accountGate.resolve();
    await expect(running).rejects.toThrow();
    expect(f.sentEvidence).toHaveLength(0);
  } finally { f.accountGate.resolve(); await running.catch(() => undefined); }
});

it('keeps an unchanged effective account set when only its presentation order changes', async () => {
  const f = runtimeFixture('before-send', { mode: 'selected', accountIds: ['account-1', 'account-2'] });
  const running = runAnalysis(query, f.deps, new AbortController().signal);
  try {
    await f.accountsEntered.promise;
    f.setScope({ mode: 'selected', accountIds: ['account-2', 'account-1'] });
    f.accountGate.resolve();
    const result = await running;
    // Evidence retains actual scope at calculation; equivalence is set-like, not a UI reorder.
    expect(result.data.accountScope.accountIds).toEqual(['account-1', 'account-2']);
    expect(f.sentEvidence).toHaveLength(1);
    expect(result.data.evidence.metrics[0]).toMatchObject({ operation: 'spending', expenseMinor: 10_000 });
  } finally { f.accountGate.resolve(); await running.catch(() => undefined); }
});

it.each(['before-send', 'after-answer'] as const)('actual local transport and API reject committed removal during %s refresh', async stage => {
  const accountGate = deferred(), accountsEntered = deferred();
  let arm = false, paused = false, chats = 0;
  const localBodies: string[] = [];
  const listAccounts = vi.fn(async () => {
    if (arm && !paused) {
      paused = true;
      accountsEntered.resolve();
      await accountGate.promise;
    }
    return allAccounts;
  });
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const target = new URL(String(url));
    if (target.origin !== config.ollamaBaseURL) throw new Error('Unexpected nonlocal request');
    if (target.pathname === '/api/tags') {
      if (stage === 'before-send' && chats === 1) arm = true;
      return Response.json({ models: [{ name: model }] });
    }
    if (target.pathname !== '/api/chat') throw new Error('Unexpected local route');
    chats += 1;
    const body = JSON.parse(String(init?.body));
    localBodies.push(body.messages[1].content);
    if (chats === 1) return Response.json({ message: { content: '{"operations":["spending"]}' } });
    if (stage === 'after-answer') arm = true;
    return Response.json({ message: { content: JSON.stringify({ references: [
      localBodies[1]!.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/u)?.[0],
    ] }) } });
  });
  vi.stubGlobal('fetch', fetcher);
  const app = await createTestApp(createRepository({
    listAccounts, listTransactions: async accountId => accountId === 'account-1' ? transactions : [],
  }), { ...config, aiEnabled: true, ollamaModel: model, openAiApiKey: 'synthetic-only', openAiModel: 'external' });
  const selectScope = (accountIds: string[]) => app.inject({
    method: 'PUT', url: '/api/v1/preferences/accounts', payload: { mode: 'selected', accountIds },
  });
  expect((await selectScope(['account-1'])).statusCode).toBe(200);
  const running = app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload: { ...query, analysis: true, provider: 'ollama' } });
  try {
    expect(await Promise.race([accountsEntered.promise.then(() => 'waiting'), running.then(() => 'completed')])).toBe('waiting');
    const changed = await selectScope(['account-2']);
    expect(changed.statusCode).toBe(200);
    expect(changed.json().data.activeAccountIds).toEqual(['account-2']);
    accountGate.resolve();
    const result = await running;
    expect(result.statusCode).not.toBe(200);
    expect(result.json()).not.toHaveProperty('data');
    expect(chats).toBe(stage === 'before-send' ? 1 : 2);
    for (const [url] of fetcher.mock.calls) expect(new URL(String(url)).origin).toBe(config.ollamaBaseURL);
    expect(localBodies[0]).not.toContain('expenseMinor');
    if (stage === 'before-send') expect(localBodies.join(' ')).not.toContain('10000');
  } finally { accountGate.resolve(); await running; }
});
