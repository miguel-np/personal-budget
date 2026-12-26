import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { ActualBudgetAdapter } from '@personal-budget/actual-adapter';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { BudgetContextManager } from '../src/budget-context.js';
import { accounts, config } from './app-test-fixtures.js';

const budgets = [
  { cloudFileId: 'clone-a', syncId: 'synthetic-sync-a', name: 'Synthetic Budget A' },
  { cloudFileId: 'clone-b', syncId: 'synthetic-sync-b', name: 'Synthetic Budget B' },
] as const;
const sameAccounts = [
  ...accounts,
  { id: 'account-2', name: 'Ahorro sintético', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 100_000 },
];
const payloads = {
  import: { accountId: 'account-1', records: [{ date: '2026-10-12', amount: -1250, payee_name: 'Extracto sintético', imported_id: 'same-import-id' }] },
  transfers: { sourceAccountId: 'account-1', destinationAccountId: 'account-2', date: '2026-10-12', amountMinor: 2550, importedId: 'same-transfer-id' },
};
type Kind = keyof typeof payloads;
type ContextRead = { data: { key: string; active: boolean }[]; movementContext: string | null };

function deferredVoid() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pb-movement-budget-context-'));
  const reads: string[] = [];
  const previews: string[] = [];
  const writes: string[] = [];
  const closed: Array<string | undefined> = [];
  const logs: string[] = [];
  const stream = new Writable({ write(chunk: Buffer, _encoding, callback) {
    logs.push(chunk.toString('utf8'));
    callback();
  } });
  let beforeRead: (() => Promise<void>) | undefined;
  let failB = false;
  function fake(budgetId?: string): ActualBudgetAdapter {
    const active = budgets.find(item => item.syncId === budgetId);
    return {
      isConfigured: Boolean(active),
      async listLocalBudgets() { return budgets; },
      async getSetupInfo() {
        return { activeBudgetName: active?.name ?? null, budgetNameAvailable: Boolean(active) && !(failB && active?.syncId === budgets[1].syncId) };
      },
      async listAccounts() { reads.push(budgetId + ':accounts'); await beforeRead?.(); return structuredClone(sameAccounts); },
      async listTransactions() { reads.push(budgetId + ':transactions'); return [{id:'synthetic-row', account:'account-1', date:'2026-10-12', amount:-1250, notes:budgetId}]; },
      async listCategories() { reads.push(budgetId + ':categories'); return []; },
      async listTransferPayees() { reads.push(budgetId + ':payees'); return [{ name: 'Traspaso sintético', accountId: 'account-2' }]; },
      async importTransactions(_id: string, records: unknown[], options: { dryRun: boolean }) {
        (options.dryRun ? previews : writes).push(budgetId!);
        return { added: records, updated: [], errors: [] };
      },
      async close() { closed.push(budgetId); },
    } as unknown as ActualBudgetAdapter;
  }
  const manager = new BudgetContextManager({
    serverURL: config.actualServerURL,
    cacheDirectory: join(root, 'cache'), stateDirectory: join(root, 'state'),
    legacyStateDirectory: join(root, 'legacy'), createAdapter: fake,
  });
  const start = () => buildApp({
    repository: manager.repository,
    config: { ...config, get actualDataDir() { return manager.getStateDirectory(); } },
    budgetContext: manager, logger: { level: 'trace', stream },
  });
  let app = await start().catch(async (error: unknown) => {
    try { await manager.close(); } finally { await rm(root, { force: true, recursive: true }); }
    throw error;
  });
  const cleanup = async () => {
    try { await app.close(); }
    finally {
      try { await manager.close(); } finally { await rm(root, { force: true, recursive: true }); }
    }
  };
  try {
    const list = async (): Promise<ContextRead> => {
      const result = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
      expect(result.statusCode).toBe(200);
      return result.json();
    };
    const inventory = await list();
    const [a, b] = inventory.data.map(item => item.key);
    const switchTo = (key: string) => app.inject({ method: 'POST', url: '/api/v1/budgets/active', payload: { key } });
    expect((await switchTo(a!)).statusCode).toBe(200);
    const submit = (kind: Kind, phase: 'preview' | 'commit', context: Record<string, unknown> = {}) =>
      app.inject({ method: 'POST', url: '/api/v1/' + kind + '/' + phase, payload: { ...payloads[kind], ...context } });
    const history = (context?: string) => app.inject({method:'GET', url:'/api/v1/transactions?accountId=account-1&startDate=2026-10-12&endDate=2026-10-12' + (context === undefined ? '' : '&expectedMovementContext=' + context)});
    const restart = async () => { await app.close(); app = await start(); };
    return { a: a!, b: b!, inventory, list, switchTo, submit, history, restart, reads, previews, writes, closed, logs, cleanup,
      onRead: (hook: () => Promise<void>) => { beforeRead = hook; },
      failSwitchToB: () => { failB = true; } };
  } catch (error) { await cleanup(); throw error; }
}

describe('movement confirmation context across cloned synthetic budgets', () => {
  it.each(['import', 'transfers'] as const)('characterizes legacy unbound %s with the same account identities', async kind => {
    const f = await fixture();
    try {
      expect((await f.submit(kind, 'preview')).statusCode).toBe(200);
      expect(f.previews).toEqual(['synthetic-sync-a']);
      expect((await f.switchTo(f.b)).statusCode).toBe(200);
      const oldUnbound = await f.submit(kind, 'commit');
      // These requests have no conditional fields. Keep legacy compatibility
      // while requiring the current official UI to opt into protection.
      expect(oldUnbound.statusCode).toBe(200);
      expect(f.writes).toEqual(['synthetic-sync-b']);
    } finally { await f.cleanup(); }
  });

  it('binds history to the reviewed activation and rejects stale ABA before repository reads', async () => {
    const f = await fixture();
    try {
      const token = (await f.list()).movementContext!;
      const first = await f.history(token);
      expect(first.statusCode).toBe(200);
      expect(first.headers['cache-control']).toBe('no-store');
      expect(first.json().data[0].notes).toBe('synthetic-sync-a');
      for (const key of [f.b, f.a]) {
        expect((await f.switchTo(key)).statusCode).toBe(200);
        f.reads.length = 0;
        const stale = await f.history(token);
        expect(stale.statusCode).toBe(409);
        expect(stale.json().error.code).toBe('MOVEMENT_CONTEXT_CHANGED');
        expect(f.reads).toEqual([]);
      }
      expect((await f.history('malformed')).statusCode).toBe(400);
      expect((await f.history()).statusCode).toBe(200);
      expect(f.logs.join('')).not.toContain(token);
      expect(f.writes).toEqual([]);
    } finally { await f.cleanup(); }
  });

  it('holds the activation lease during a conditional history read', async () => {
    const f = await fixture();
    const entered = deferredVoid();
    const release = deferredVoid();
    let switching: ReturnType<typeof f.switchTo> | undefined;
    try {
      const token = (await f.list()).movementContext!;
      f.onRead(() => { entered.resolve(); return release.promise; });
      const history = f.history(token);
      await entered.promise;
      switching = f.switchTo(f.b);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(f.closed).not.toContain('synthetic-sync-a');
      release.resolve();
      const result = await history;
      expect(result.statusCode).toBe(200);
      expect(result.json().data[0].notes).toBe('synthetic-sync-a');
      expect((await switching).statusCode).toBe(200);
      expect(f.writes).toEqual([]);
    } finally { release.resolve(); await switching; await f.cleanup(); }
  });

  it('existing expectedBudgetKey blocks direct B import but not a return to A', async () => {
    const f = await fixture();
    try {
      expect((await f.submit('import', 'preview', { expectedBudgetKey: f.a })).statusCode).toBe(200);
      expect((await f.switchTo(f.b)).statusCode).toBe(200);
      const direct = await f.submit('import', 'commit', { expectedBudgetKey: f.a });
      expect(direct.statusCode).toBe(409);
      expect(direct.json().error.code).toBe('IMPORT_BUDGET_CHANGED');
      expect(f.writes).toEqual([]);
      expect((await f.switchTo(f.a)).statusCode).toBe(200);
      expect((await f.submit('import', 'commit', { expectedBudgetKey: f.a })).statusCode).toBe(200);
      expect(f.writes).toEqual(['synthetic-sync-a']);
    } finally { await f.cleanup(); }
  });

  it.each(['import', 'transfers'] as const)('rejects stale opt-in %s review in B and after switching back to A', async kind => {
    const f = await fixture();
    try {
      expect(f.inventory.movementContext).toBeNull();
      const reviewed = await f.list();
      expect(reviewed.movementContext).toMatch(/^[a-f0-9]{64}$/u);
      expect(reviewed.movementContext).not.toBe(f.a);
      expect(reviewed.movementContext).not.toBe(f.b);
      expect(reviewed.data.filter(item => item.active).map(item => item.key)).toEqual([f.a]);
      const old = { expectedMovementContext: reviewed.movementContext };
      expect((await f.submit(kind, 'preview', old)).statusCode).toBe(200);
      expect(f.previews).toEqual(['synthetic-sync-a']);
      expect((await f.switchTo(f.b)).statusCode).toBe(200);
      const inB = await f.list();
      expect(inB.movementContext).not.toBe(reviewed.movementContext);
      f.reads.length = 0;
      for (const phase of ['preview', 'commit'] as const) {
        const response = await f.submit(kind, phase, old);
        expect(response.statusCode).toBe(409);
        expect(response.json().error.code).toBe('MOVEMENT_CONTEXT_CHANGED');
        expect(response.body).not.toContain(reviewed.movementContext);
        expect(response.body).not.toContain(inB.movementContext);
      }
      expect(f.reads).toEqual([]);
      expect(f.writes).toEqual([]);
      expect((await f.switchTo(f.a)).statusCode).toBe(200);
      const returned = await f.list();
      expect(returned.movementContext).not.toBe(reviewed.movementContext);
      f.reads.length = 0;
      expect((await f.submit(kind, 'commit', old)).statusCode).toBe(409);
      expect(f.reads).toEqual([]);
      expect(f.writes).toEqual([]);
      const fresh = { expectedMovementContext: returned.movementContext };
      expect((await f.submit(kind, 'preview', fresh)).statusCode).toBe(200);
      expect((await f.submit(kind, 'commit', fresh)).statusCode).toBe(200);
      expect(f.previews).toEqual(['synthetic-sync-a', 'synthetic-sync-a']);
      expect(f.writes).toEqual(['synthetic-sync-a']);
      expect(f.logs.join('')).not.toContain(reviewed.movementContext);
      expect(f.logs.join('')).not.toContain(inB.movementContext);
    } finally { await f.cleanup(); }
  });

  it('retains the context for an unchanged or failed selection, expires it across app restart and rejects malformed input', async () => {
    const f = await fixture();
    try {
      const review = await f.list();
      expect(review.movementContext).toMatch(/^[a-f0-9]{64}$/u);
      expect((await f.switchTo(f.a)).statusCode).toBe(200);
      expect((await f.list()).movementContext).toBe(review.movementContext);
      f.failSwitchToB();
      expect((await f.switchTo(f.b)).statusCode).toBe(503);
      expect((await f.list()).movementContext).toBe(review.movementContext);
      await f.restart();
      const fresh = await f.list();
      expect(fresh.movementContext).not.toBe(review.movementContext);
      f.reads.length = 0;
      for (const kind of ['import', 'transfers'] as const) {
        expect((await f.submit(kind, 'commit', { expectedMovementContext: review.movementContext })).statusCode).toBe(409);
        expect((await f.submit(kind, 'commit', { expectedMovementContext: 'malformed' })).statusCode).toBe(400);
      }
      expect(f.reads).toEqual([]);
      expect(f.writes).toEqual([]);
    } finally { await f.cleanup(); }
  });

  it.each(['import', 'transfers'] as const)('lets an already admitted conditional %s commit finish in A while B waits', async kind => {
    const f = await fixture();
    const entered = deferredVoid();
    const release = deferredVoid();
    let pending: ReturnType<typeof f.switchTo> | undefined;
    try {
      const review = await f.list();
      expect(review.movementContext).toMatch(/^[a-f0-9]{64}$/u);
      f.onRead(() => { entered.resolve(); return release.promise; });
      const committed = f.submit(kind, 'commit', { expectedMovementContext: review.movementContext });
      await entered.promise;
      pending = f.switchTo(f.b);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(f.closed).not.toContain('synthetic-sync-a');
      expect(f.writes).toEqual([]);
      release.resolve();
      expect((await committed).statusCode).toBe(200);
      expect((await pending).statusCode).toBe(200);
      expect(f.closed).toContain('synthetic-sync-a');
      expect(f.writes).toEqual(['synthetic-sync-a']);
    } finally { release.resolve(); await pending; await f.cleanup(); }
  });
});
