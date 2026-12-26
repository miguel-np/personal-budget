import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActualBudgetAdapter, FirstBudgetIdentity, FirstBudgetInput } from '@personal-budget/actual-adapter';
import { BudgetContextManager } from '../src/budget-context.js';
import { buildApp } from '../src/app.js';
import { config } from './app-test-fixtures.js';

const input = { name: 'Mi presupuesto', currency: 'EUR' };
const identity: FirstBudgetIdentity = { ...input, cloudFileId: '00000000-0000-4000-8000-000000000001', syncId: '00000000-0000-4000-8000-000000000002', categorySignature: '[]' };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pb-first-budget-manager-')));
  const cacheDirectory = join(root, 'cache');
  const stateDirectory = join(root, 'state');
  const legacyStateDirectory = join(root, 'legacy');
  await mkdir(legacyStateDirectory);
  let opened = false;
  let created = false;
  const events: string[] = [];
  const create = vi.fn(async (fields: FirstBudgetInput) => { expect(fields).toEqual(input); created = true; return identity; });
  let failDownload = false;
  let failInventory = false;
  const createAdapter = (budgetId?: string, directory = cacheDirectory): ActualBudgetAdapter => {
    if (opened) throw new Error('SDK singleton overlap');
    opened = true;
    events.push('open:' + (budgetId ?? 'probe') + ':' + (directory === cacheDirectory ? 'main' : 'verify'));
    return {
      isConfigured: Boolean(budgetId),
      async inspectFirstBudgetInventory() { if (failInventory || created) throw new Error('cannot verify empty'); },
      createFirstBudget: create,
      async verifyFirstBudgetDownload(expected: FirstBudgetIdentity) {
        expect(expected).toEqual(identity);
        events.push('verified:' + (directory === cacheDirectory ? 'main' : 'fresh-cache'));
        if (directory !== cacheDirectory && failDownload) throw new Error('uncertain');
      },
      async listLocalBudgets() { return created ? [{ cloudFileId: identity.cloudFileId, syncId: identity.syncId, name: identity.name }] : []; },
      async getSetupInfo() { return { activeBudgetName: identity.name, budgetNameAvailable: true, actualDefaultCurrencyCode: 'EUR' }; },
      async close() { events.push('close'); opened = false; },
      async closeWithoutBudgetSync() { events.push('close'); opened = false; },
    } as unknown as ActualBudgetAdapter;
  };
  const options = { serverURL: 'http://127.0.0.1:5006', password: 'synthetic-only', cacheDirectory, stateDirectory, legacyStateDirectory, createAdapter };
  const manager = new BudgetContextManager(options);
  await manager.initialize();
  for (const path of [cacheDirectory, stateDirectory, legacyStateDirectory]) expect(await realpath(path)).toBe(resolve(path));
  const app = await buildApp({ repository: manager.repository, config: { ...config, get actualDataDir() { return manager.getStateDirectory(); } }, budgetContext: manager, logger: false });
  cleanup.push(async () => { await app.close(); await manager.close(); await rm(root,{ recursive: true, force: true }); });
  const preview = (overrides = {}) => app.inject({ method: 'POST', url: '/api/v1/budgets/preview', payload: { name: input.name, ...overrides } });
  const commit = (reviewToken: string, overrides = {}) => app.inject({ method: 'POST', url: '/api/v1/budgets', payload: { name: input.name, reviewToken, confirmed: true, ...overrides } });
  return { manager, app, events, create, preview, commit, options, failDownload: () => { failDownload = true; }, failInventory: () => { failInventory = true; } };
}

describe('first budget creation through the API', () => {
  it('uses explicit review then one creation and isolated durable verification before activation', async () => {
    const f = await fixture();
    const reviewed = await f.preview();
    expect(reviewed.statusCode).toBe(200);
    expect(reviewed.json().data).toMatchObject({ ...input, reviewToken: expect.any(String) });
    expect(f.create).not.toHaveBeenCalled();
    const result = await f.commit(reviewed.json().data.reviewToken);
    expect(result.statusCode).toBe(201);
    expect(result.json()).toMatchObject({ data: { name: input.name, active: true, key: expect.stringMatching(/^[a-f0-9]{64}$/) }, movementContext: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(f.events).toContain('verified:fresh-cache');
    expect(f.events).toContain('verified:main');
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.manager.hasActiveBudget).toBe(true);
    expect((await f.commit(reviewed.json().data.reviewToken)).statusCode).toBe(409);
    expect(f.create).toHaveBeenCalledOnce();
    expect(await readFile(join(f.manager.getStateDirectory(), '.personal-budget-context.json'), 'utf8')).toContain(result.json().data.key);
  });
  it('rejects unknown currency override, stale review, and legacy state before writes', async () => {
    const f = await fixture();
    expect((await f.preview({ currency: 'GBP' })).statusCode).toBe(400);
    const review = (await f.preview()).json().data;
    expect((await f.commit(review.reviewToken, { name: 'Other' })).statusCode).toBe(409);
    await writeFile(join(f.options.legacyStateDirectory, 'currency-preferences.json'), '{}');
    expect((await f.preview()).statusCode).toBe(503);
    expect(f.create).not.toHaveBeenCalled();
  });
  it('fails closed across restarts if the new ledger could not be independently downloaded', async () => {
    const f = await fixture();
    f.failDownload();
    const review = (await f.preview()).json().data;
    expect((await f.commit(review.reviewToken)).statusCode).toBe(502);
    expect(f.manager.hasActiveBudget).toBe(false);
    const marker = JSON.parse(await readFile(join(f.options.stateDirectory, '.first-budget-creation.json'), 'utf8'));
    expect(marker).toMatchObject({ status: 'pending', verifiedRemote: { cloudFileId: identity.cloudFileId, syncId: identity.syncId, categoryDigest: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    const recheck = await f.app.inject({ method: 'GET', url: '/api/v1/budgets' });
    expect(recheck.json()).toEqual({ data: [], movementContext: null, creationPending: true });
    expect((await f.app.inject({ method: 'POST', url: '/api/v1/budgets/active', payload: { key: 'a'.repeat(64) } })).statusCode).toBe(409);
    expect((await f.preview()).statusCode).toBe(409);
    await f.manager.close();
    const beforeRestart = [...f.events];
    // Even changing the configured sync ID after an uncertain creation must
    // not initialize the SDK or permit ordinary ledger reads on startup.
    const restarted = new BudgetContextManager({ ...f.options, initialBudgetId: identity.syncId });
    await restarted.initialize();
    const restartedApp = await buildApp({ repository: restarted.repository, config: { ...config, get actualDataDir() { return restarted.getStateDirectory(); } }, budgetContext: restarted, logger: false });
    try {
      expect(restarted.hasActiveBudget).toBe(false);
      expect(restarted.repository.isConfigured).toBe(false);
      expect((await restartedApp.inject({ method: 'GET', url: '/ready' })).json().status).toBe('budget_selection_required');
      expect((await restartedApp.inject({ method: 'GET', url: '/api/v1/accounts' })).statusCode).toBe(503);
      await expect(restarted.repository.listAccounts()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
      expect(f.events).toEqual(beforeRestart);
      expect((await restartedApp.inject({ method: 'GET', url: '/api/v1/budgets' })).json()).toEqual({ data: [], movementContext: null, creationPending: true });
      expect(restarted.hasActiveBudget).toBe(false);
      await expect(restarted.inspectFirstBudgetCreation()).rejects.toMatchObject({ code: 'BUDGET_CREATION_PENDING' });
      expect(f.events).toEqual(beforeRestart);
      expect(f.create).toHaveBeenCalledOnce();
    } finally { await restartedApp.close(); await restarted.close(); }
  });
  it('refuses creation over unenumerable local cache contents even when remote inventory is empty', async () => {
    const f = await fixture();
    await mkdir(join(f.options.cacheDirectory, 'orphan-cache'));
    expect((await f.preview()).statusCode).toBe(503);
    expect(f.create).not.toHaveBeenCalled();
  });

  it('serializes competing commits and never repeats creation', async () => {
    const f = await fixture();
    const a = (await f.preview()).json().data.reviewToken;
    const b = (await f.preview()).json().data.reviewToken;
    let release!: () => void;
    let entered!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const original = f.create.getMockImplementation()!;
    f.create.mockImplementationOnce(async fields => {
      entered();
      await barrier;
      return original(fields);
    });
    const first = f.commit(a);
    await started;
    try {
      expect((await f.commit(b)).statusCode).toBe(503);
      expect(f.create).toHaveBeenCalledOnce();
    } finally { release(); }
    expect((await first).statusCode).toBe(201);
    expect((await f.commit(b)).statusCode).toBe(409);
    expect(f.create).toHaveBeenCalledOnce();
  });

  it('poisons the process on an uncertain creation even if the operation marker cannot be relied on', async () => {
    const f = await fixture();
    f.failDownload();
    const token = (await f.preview()).json().data.reviewToken;
    expect((await f.commit(token)).statusCode).toBe(502);
    const before = [...f.events];
    // Simulate an absent or not-durable marker in this disposable fixture.
    await rm(join(f.options.stateDirectory, '.first-budget-creation.json'));
    expect((await f.app.inject({ method: 'GET', url: '/api/v1/budgets' })).json()).toEqual({ data: [], movementContext: null, creationPending: true });
    expect((await f.preview()).statusCode).toBe(409);
    expect(f.events).toEqual(before);
    expect(f.create).toHaveBeenCalledOnce();
  });

});
