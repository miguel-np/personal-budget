import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { ActualBudgetAdapter } from '@personal-budget/actual-adapter';
import { buildApp } from '../src/app.js';
import { BudgetContextManager } from '../src/budget-context.js';
import { beginFirstBudgetIntent, recordFirstBudgetIdentity, firstBudgetIntentState } from '../src/first-budget-intent.js';
import { config, createRepository } from './app-test-fixtures.js';

test('strict ledger review is bound to the exact snapshot and cannot be replayed', async () => {
  const write = vi.fn(async () => {});
  let snapshot = 'old';
  const repo = createRepository({
    reviewLedgerAction: async () => ({ summary: 'Cambio', snapshot, currency: 'EUR' }),
    commitLedgerAction: write, balanceAt: async () => 1200,
  });
  const dir = await mkdtemp(join(tmpdir(), 'ledger-'));
  const manager = { hasActiveBudget: true, getActiveBudgetKey: () => 'a'.repeat(64), getActivationRevision: () => 1,
    refreshBudgets: async () => [], firstBudgetCreationPending: async () => false } as unknown as BudgetContextManager;
  const app = await buildApp({ repository: repo, budgetContext: manager, config: { ...config, actualDataDir: dir }, logger: false });
  try {
    const expectedMovementContext = (await app.inject('/api/v1/budgets')).json().movementContext;
    const post = (path: string, payload: object) => app.inject({ method: 'POST', url: '/api/v1/management/' + path, payload: { expectedMovementContext, ...payload } });
    const input = { action: 'delete-entry', id: 'expense-1', account: 'account-1', date: '2026-10-02', amount: -10000 };
    expect((await post('preview', { input: { ...input, force: true } })).statusCode).toBe(400);
    expect((await post('preview', { input, expectedMovementContext: '0'.repeat(64) })).statusCode).toBe(409);
    expect((await post('balance', { account: 'account-1', date: input.date })).json().data).toEqual({ currency: 'EUR', amount: 1200 });
    const exact = { action: 'create-rule', name: 'Coffee House', destination: 'food', exact: true };
    const token = (await post('preview', { input: exact })).json().data.reviewToken;
    expect((await post('commit', { input: { ...exact, exact: false }, reviewToken: token, confirmed: true })).statusCode).toBe(400);
    expect(write).not.toHaveBeenCalled();
    const review = async () => ({ input, reviewToken: (await post('preview', { input })).json().data.reviewToken, confirmed: true });
    const stale = await review();
    snapshot = 'changed';
    expect((await post('commit', stale)).statusCode).toBe(400);
    expect(write).not.toHaveBeenCalled();
    const commit = await review();
    expect((await post('commit', commit)).json().data).toEqual({ verified: true });
    expect((await post('commit', commit)).statusCode).toBe(400);
    expect(write).toHaveBeenCalledOnce();
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});

test.each([true, false])('explicit first budget recovery requires exact signature match (%s)', async match => {
  // Match the canonical directory contract on Windows (junctions and path casing).
  const root = await realpath(await mkdtemp(join(tmpdir(), 'recover-')));
  const stateDirectory = join(root, 'state'), cacheDirectory = join(root, 'cache');
  const input = { name: 'Ejemplo', currency: 'EUR' };
  const id = { ...input, cloudFileId: '00000000-0000-4000-8000-000000000001', syncId: '00000000-0000-4000-8000-000000000002', categorySignature: 'exact' };
  await mkdir(stateDirectory, { mode: 0o700 });
  const pending = await beginFirstBudgetIntent(stateDirectory, input);
  await recordFirstBudgetIdentity(stateDirectory, pending, id);
  const inspectFirstDownload = vi.fn(async () => match ? 'exact' : 'different');
  const manager = new BudgetContextManager({ stateDirectory, cacheDirectory, legacyStateDirectory: join(root, 'legacy'),
    serverURL: 'http://127.0.0.1:5006', password: 'synthetic', createAdapter: () => ({
      inspectFirstDownload, closeWithoutBudgetSync: async () => {},
    } as unknown as ActualBudgetAdapter) });
  await manager.initialize();
  const local = join(cacheDirectory, 'Example-123');
  await mkdir(local, { mode: 0o700 });
  for (const file of ['metadata.json', 'db.sqlite']) await writeFile(join(local, file), 'synthetic', { mode: 0o600 });
  const app = await buildApp({ repository: manager.repository, config: { ...config, actualDataDir: manager.getStateDirectory() }, budgetContext: manager, logger: false });
  try {
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/budgets/recovery', payload });
    const response = await post({ preview: true });
    expect(response.statusCode, response.body).toBe(200);
    expect(inspectFirstDownload).not.toHaveBeenCalled();
    const commit = { confirmed: true, reviewToken: response.json().data.reviewToken };
    expect((await post(commit)).statusCode).toBe(match ? 200 : 409);
    expect(await firstBudgetIntentState(stateDirectory)).toBe(match ? 'completed' : 'pending');
    expect((await post(commit)).statusCode).toBe(409);
    expect(inspectFirstDownload).toHaveBeenCalledTimes(match ? 2 : 1);
  } finally { await app.close(); await manager.close(); await rm(root, { recursive: true, force: true }); }
});

test('additional budget is reviewed once, independently loaded and receives its own empty partition', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'additional-')));
  const stateDirectory = join(root, 'state'), cacheDirectory = join(root, 'cache');
  const first = { name: 'Primero', cloudFileId: 'one', syncId: 'first' };
  const second = { name: 'Segundo', cloudFileId: 'two', syncId: 'second', currency: 'EUR', categorySignature: 'digest' };
  const createAdditional = vi.fn(async () => second);
  const verifyAdditional = vi.fn(async () => {});
  const manager = new BudgetContextManager({
    stateDirectory, cacheDirectory, legacyStateDirectory: join(root, 'legacy'),
    serverURL: 'http://127.0.0.1:5006', password: 'synthetic', createAdapter: (id) => ({
      isConfigured: Boolean(id),
      additionalInventory: async () => [{ fileId: first.cloudFileId, groupId: first.syncId, name: first.name, deleted: false }],
      listLocalBudgets: async () => id === second.syncId ? [first, second] : [first],
      getSetupInfo: async () => ({ budgetNameAvailable: true, activeBudgetName: first.name }),
      createAdditional, verifyAdditional, closeWithoutBudgetSync: async () => {}, close: async () => {},
    } as unknown as ActualBudgetAdapter),
  });
  await manager.initialize();
  const app = await buildApp({ repository: manager.repository, config: { ...config, get actualDataDir() { return manager.getStateDirectory(); } }, budgetContext: manager, logger: false });
  try {
    const expectedMovementContext = (await app.inject('/api/v1/budgets')).json().movementContext;
    const original = manager.getStateDirectory();
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/budgets/additional', payload: { expectedMovementContext, name: second.name, ...payload } });
    expect((await post({ name: first.name })).statusCode).toBe(409);
    const preview = await post({});
    expect(preview.statusCode).toBe(200);
    expect(createAdditional).not.toHaveBeenCalled();
    const body = { reviewToken: preview.json().data.reviewToken, confirmed: true };
    const result = await post(body);
    expect(result.statusCode, result.body).toBe(201);
    expect(result.json().movementContext).not.toBe(expectedMovementContext);
    expect(manager.getStateDirectory()).not.toBe(original);
    expect(verifyAdditional).toHaveBeenCalledWith(second);
    expect((await post(body)).statusCode).toBe(409);
    expect(createAdditional).toHaveBeenCalledOnce();
  } finally { await app.close(); await manager.close(); await rm(root, { recursive: true, force: true }); }
});
