import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActualBudgetAdapter } from '@personal-budget/actual-adapter';
import { BudgetContextManager } from '../src/budget-context.js';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config.js';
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



const budgets = [
  { cloudFileId: 'fixture-a', syncId: 'sync-a', name: 'Budget A' },
  { cloudFileId: 'fixture-b', syncId: 'sync-b', name: 'Budget B' },
];
const payload = {
  accountId: 'same-account-in-both-budgets',
  records: [{ date: '2026-12-08', amount: -1234, payee_name: 'Synthetic', imported_id: 'same-import-id' }],
};

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pb-import-context-'));
  const reads: string[] = [];
  const preview: string[] = [];
  const writes: string[] = [];
  const closed: Array<string | undefined> = [];
  const logs: string[] = [];
  const stream = new Writable({ write(chunk: Buffer, _encoding, callback) {
    logs.push(chunk.toString('utf8'));
    callback();
  } });
  let beforeRead: (() => Promise<void>) | undefined;
  function fake(budgetId?: string): ActualBudgetAdapter {
    return {
      isConfigured: Boolean(budgetId),
      async listLocalBudgets() { return budgets; },
      async getSetupInfo() {
        return { budgetNameAvailable: true, activeBudgetName: budgets.find((b) => b.syncId === budgetId)?.name };
      },
      async listAccounts() {
        reads.push(budgetId!);
        await beforeRead?.();
        return [{ id: payload.accountId, closed: false }];
      },
      async listCategories() { return []; },
      async importTransactions(_id: string, records: unknown[], options: { dryRun: boolean }) {
        (options.dryRun ? preview : writes).push(budgetId!);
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
  const app = await buildApp({
    repository: manager.repository,
    config: { ...config, get actualDataDir() { return manager.getStateDirectory(); } },
    budgetContext: manager,
    logger: { level: 'trace', stream },
  });
  const inventory = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
  expect(inventory.statusCode).toBe(200);
  const [a, b] = inventory.json().data.map((entry: { key: string }) => entry.key);
  const switchTo = (key: string) => app.inject({ method: 'POST', url: '/api/v1/budgets/active', payload: { key } });
  expect((await switchTo(a)).statusCode).toBe(200);
  const submit = (phase: 'preview' | 'commit', expectedBudgetKey?: string) => app.inject({
    method: 'POST', url: '/api/v1/import/' + phase,
    payload: expectedBudgetKey === undefined ? payload : { ...payload, expectedBudgetKey },
  });
  const cleanup = async () => {
    try { await app.close(); await manager.close(); }
    finally { await rm(root, { force: true, recursive: true }); }
  };
  return { a, b, submit, switchTo, reads, preview, writes, closed, logs, cleanup,
    onRead: (hook: () => Promise<void>) => { beforeRead = hook; } };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

describe('import budget precondition using real HTTP routes and synthetic budgets', () => {
  it('previews in A and rejects both stale phases in B before touching the adapter, with no keys in the reply', async () => {
    const f = await fixture();
    try {
      expect((await f.submit('preview', f.a)).statusCode).toBe(200);
      expect(f.preview).toEqual(['sync-a']);
      expect((await f.switchTo(f.b)).statusCode).toBe(200);
      for (const phase of ['preview', 'commit'] as const) {
        const response = await f.submit(phase, f.a);
        expect(response.statusCode).toBe(409);
        expect(response.json().error.code).toBe('IMPORT_BUDGET_CHANGED');
        expect(response.body).not.toContain(f.a);
        expect(response.body).not.toContain(f.b);
      }
      expect(f.reads).toEqual(['sync-a']);
      expect(f.writes).toEqual([]);
      expect((await f.submit('commit', 'not-an-opaque-key')).statusCode).toBe(400);
      expect(f.writes).toEqual([]);
      expect((await f.submit('commit')).statusCode).toBe(200);
      expect(f.writes).toEqual(['sync-b']);
      expect(f.logs.join('')).not.toContain(f.a);
      expect(f.logs.join('')).not.toContain(f.b);
    } finally { await f.cleanup(); }
  });

  it('lets admitted commit finish in A while a switch waits before closing its adapter', async () => {
    const f = await fixture();
    const entered = gate();
    const releaseRead = gate();
    let pending: ReturnType<typeof f.switchTo> | undefined;
    try {
      f.onRead(() => { entered.open(); return releaseRead.promise; });
      const committed = f.submit('commit', f.a);
      await entered.promise;
      pending = f.switchTo(f.b);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(f.closed).not.toContain('sync-a');
      expect(f.writes).toEqual([]);
      releaseRead.open();
      expect((await committed).statusCode).toBe(200);
      expect((await pending).statusCode).toBe(200);
      expect(f.closed).toContain('sync-a');
      expect(f.writes).toEqual(['sync-a']);
    } finally { releaseRead.open(); await pending; await f.cleanup(); }
  });
});
