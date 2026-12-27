import { expect, it, vi } from 'vitest';
import { AiProviderCancelledError } from '../src/ai-provider.js';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import { previewAnalysis, runAnalysis } from '../src/analysis-runtime.js';
import type { AssistantRoutesDependencies } from '../src/assistant-routes.js';
import { defaultAccountScope } from '../src/account-scope.js';
import { defaultCurrencyPreferences } from '../src/currency-preferences.js';
import { sanitizedErrorResponse } from '../src/api-errors.js';
import { accounts, categories, config, transactions } from './app-test-fixtures.js';

const query = { model: 'local-calculation', question: '', startDate: '2026-10-01', endDate: '2026-10-31' };
const plan = { operations: ['summary'] as ['summary'] };
const reviewInstance = 'synthetic-instance';

function deferredVoid() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const listAccounts = vi.fn(async () => accounts);
  const listCategories = vi.fn(async () => categories);
  const transactionsForAccounts = vi.fn(async () => transactions);
  const accountScopePreference = vi.fn(async () => defaultAccountScope());
  const currencyPreferences = vi.fn(async () => defaultCurrencyPreferences('EUR'));
  const registry = new AiProviderRegistry([]);
  const resolveProvider = vi.spyOn(registry, 'getForTask');
  const deps: AssistantRoutesDependencies = {
    config, repository: { listAccounts, listCategories }, budgetActivationRevision: () => 1,
    aiProviderRegistry: registry, currencyPreferences, accountScopePreference, transactionsForAccounts,
    webSearchProvider: { search: vi.fn(async () => { throw new Error('Unexpected search'); }) },
    assertPeriod: vi.fn(), allowWebSearchRequest: () => false,
    reserveRemoteRequest: () => ({ allowed: false, retryAfterSeconds: 1 }), sanitizedErrorResponse,
  };
  const reads = [listAccounts, accountScopePreference, currencyPreferences];
  const reviewed = async () => {
    const preview = await previewAnalysis(query, deps, plan, reviewInstance);
    reads.forEach(read => read.mockClear());
    return { plan, revision: preview.revision, reviewInstance };
  };
  return { deps, reads, listAccounts, listCategories, transactionsForAccounts, accountScopePreference, currencyPreferences, resolveProvider, reviewed };
}

it.each([false, true])('does not acquire scope or a provider for an already cancelled calculation (reviewed: %s)', async reviewed => {
  const f = fixture();
  const review = reviewed ? await f.reviewed() : undefined;
  const controller = new AbortController();
  controller.abort();
  await expect(runAnalysis(query, f.deps, controller.signal, review)).rejects.toBeInstanceOf(AiProviderCancelledError);
  for (const read of f.reads) expect(read).not.toHaveBeenCalled();
  expect(f.listCategories).not.toHaveBeenCalled();
  expect(f.transactionsForAccounts).not.toHaveBeenCalled();
  expect(f.resolveProvider).not.toHaveBeenCalled();
});

it('does not resolve the local model after cancellation while the initial scope is still loading', async () => {
  const f = fixture();
  const entered = deferredVoid();
  const release = deferredVoid();
  f.listAccounts.mockImplementationOnce(async () => { entered.resolve(); await release.promise; return accounts; });
  const controller = new AbortController();
  const running = runAnalysis(query, f.deps, controller.signal);
  const rejected = expect(running).rejects.toBeInstanceOf(AiProviderCancelledError);
  try {
    await entered.promise;
    controller.abort();
    release.resolve();
    await rejected;
    expect(f.listAccounts).toHaveBeenCalledOnce();
    expect(f.currencyPreferences).not.toHaveBeenCalled();
    expect(f.accountScopePreference).not.toHaveBeenCalled();
    expect(f.resolveProvider).not.toHaveBeenCalled();
    expect(f.listCategories).not.toHaveBeenCalled();
    expect(f.transactionsForAccounts).not.toHaveBeenCalled();
  } finally { release.resolve(); }
});

it.each(['currency', 'preference'] as const)('does not continue scope acquisition after cancellation during %s preference', async stage => {
  const f = fixture();
  const entered = deferredVoid();
  const release = deferredVoid();
  async function pause<T>(value: T) { entered.resolve(); await release.promise; return value; }
  if (stage === 'currency') f.currencyPreferences.mockImplementationOnce(() => pause(defaultCurrencyPreferences('EUR')));
  else f.accountScopePreference.mockImplementationOnce(() => pause(defaultAccountScope()));
  const controller = new AbortController();
  const running = runAnalysis(query, f.deps, controller.signal);
  const rejected = expect(running).rejects.toBeInstanceOf(AiProviderCancelledError);
  try {
    await entered.promise;
    const before = f.reads.map(read => read.mock.calls.length);
    controller.abort();
    release.resolve();
    await rejected;
    expect(f.reads.map(read => read.mock.calls.length)).toEqual(before);
    if (stage === 'currency') expect(f.accountScopePreference).not.toHaveBeenCalled();
    expect(f.resolveProvider).not.toHaveBeenCalled();
    expect(f.listCategories).not.toHaveBeenCalled();
    expect(f.transactionsForAccounts).not.toHaveBeenCalled();
  } finally { release.resolve(); }
});

it.each(['scope', 'categories', 'transactions'] as const)('starts no further reads after cancelling during %s acquisition', async stage => {
  const f = fixture();
  const review = await f.reviewed();
  const entered = deferredVoid();
  const release = deferredVoid();
  async function pause<T>(value: T) { entered.resolve(); await release.promise; return value; }
  if (stage === 'scope') f.listAccounts.mockImplementationOnce(() => pause(accounts));
  if (stage === 'categories') f.listCategories.mockImplementationOnce(() => pause(categories));
  if (stage === 'transactions') f.transactionsForAccounts.mockImplementationOnce(() => pause(transactions));
  const controller = new AbortController();
  const running = runAnalysis(query, f.deps, controller.signal, review);
  const rejected = expect(running).rejects.toBeInstanceOf(AiProviderCancelledError);
  try {
    await entered.promise;
    const allReads = [...f.reads, f.listCategories, f.transactionsForAccounts];
    const countBefore = allReads.map(read => read.mock.calls.length);
    controller.abort();
    release.resolve();
    await rejected;
    expect(allReads.map(read => read.mock.calls.length)).toEqual(countBefore);
    expect(f.resolveProvider).not.toHaveBeenCalled();
  } finally { release.resolve(); }
});

it('continues a valid reviewed calculation without resolving any model', async () => {
  const f = fixture();
  const review = await f.reviewed();
  const result = await runAnalysis(query, f.deps, new AbortController().signal, review);
  expect(result.data.evidence.metrics).toMatchObject([{ operation: 'summary' }]);
  expect(f.listCategories).toHaveBeenCalledOnce();
  expect(f.transactionsForAccounts).toHaveBeenCalledOnce();
  expect(f.resolveProvider).not.toHaveBeenCalled();
});

it.each([
  ['2026-09-01', '2026-10-01'], ['2026-10-15', '2026-11-15'], ['2026-09-30', '2026-09-01'],
])('rejects invalid comparison %s to %s before acquiring any scope', async (previousStartDate, previousEndDate) => {
  const f = fixture();
  await expect(runAnalysis({ ...query, previousStartDate, previousEndDate }, f.deps, new AbortController().signal))
    .rejects.toThrow();
  for (const read of [...f.reads, f.resolveProvider, f.transactionsForAccounts]) expect(read).not.toHaveBeenCalled();
});

it('discards a mixed activation snapshot before resolving a provider', async () => {
  const f = fixture();
  const deps = { ...f.deps, budgetActivationRevision: vi.fn().mockReturnValueOnce(1).mockReturnValue(2) };
  await expect(runAnalysis(query, deps, new AbortController().signal)).rejects.toThrow();
  expect(f.resolveProvider).not.toHaveBeenCalled();
});
