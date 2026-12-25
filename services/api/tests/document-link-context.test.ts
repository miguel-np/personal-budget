import { copyFile, cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActualBudgetAdapter } from '@personal-budget/actual-adapter';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { BudgetContextManager } from '../src/budget-context.js';
import { readDocumentIndex, type DocumentMetadata } from '../src/documents-store.js';
import { accounts, categories, config, transactions } from './app-test-fixtures.js';

type Link = DocumentMetadata['links'][number];
type DocumentRead = { data: DocumentMetadata[]; linkContext: string };

const budgets = [
  { cloudFileId: 'clone-a', syncId: 'synthetic-sync-a', name: 'Synthetic Budget A' },
  { cloudFileId: 'clone-b', syncId: 'synthetic-sync-b', name: 'Synthetic Budget B' },
] as const;
const first: Link = { transactionId: 'income-1', accountId: 'account-1', transactionDate: '2026-10-01' };
const second: Link = { transactionId: 'expense-1', accountId: 'account-1', transactionDate: '2026-10-02' };
const third: Link = { transactionId: 'transfer-1', accountId: 'account-1', transactionDate: '2026-10-02' };

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pb-document-link-context-'));
  const reads: string[] = [];
  function fake(budgetId?: string): ActualBudgetAdapter {
    const active = budgets.find(item => item.syncId === budgetId);
    return {
      isConfigured: Boolean(active),
      async listLocalBudgets() { return budgets; },
      async getSetupInfo() {
        return { activeBudgetName: active?.name ?? null, budgetNameAvailable: Boolean(active) };
      },
      async listAccounts() { reads.push(budgetId + ':accounts'); return structuredClone(accounts); },
      async listCategories() { reads.push(budgetId + ':categories'); return structuredClone(categories); },
      async listTransactions(accountId: string, startDate: string, endDate: string) {
        reads.push(budgetId + ':transactions');
        return structuredClone(transactions.filter(row => row.account === accountId && row.date >= startDate && row.date <= endDate));
      },
      async close() {},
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
    budgetContext: manager, logger: false,
  });
  let app = await start().catch(async error => {
    try { await manager.close(); } finally { await rm(root, { force: true, recursive: true }); }
    throw error;
  });
  async function cleanup() {
    try { await app.close(); }
    finally {
      try { await manager.close(); }
      finally { await rm(root, { force: true, recursive: true }); }
    }
  }
  try {
    const inventory = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
    expect(inventory.statusCode).toBe(200);
    const [a, b] = inventory.json().data.map((entry: { key: string }) => entry.key);
    const switchTo = (key: string) => app.inject({ method: 'POST', url: '/api/v1/budgets/active', payload: { key } });
    expect((await switchTo(a)).statusCode).toBe(200);
    const aDirectory = manager.getStateDirectory();
    const uploaded = await app.inject({
      method: 'POST', url: '/api/v1/documents',
      headers: { 'content-type': 'application/octet-stream',
        'x-document-metadata': JSON.stringify({ displayName: 'Justificante sintético', classification: 'receipt' }) },
      payload: Buffer.from('%PDF-1.4\nsynthetic only\n%%EOF', 'ascii'),
    });
    expect(uploaded.statusCode).toBe(201);
    const id = (uploaded.json().data as DocumentMetadata).id;
    const linkUrl = '/api/v1/documents/' + id + '/links';
    const list = async (): Promise<DocumentRead> => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/documents?includeArchived=true' });
      expect(response.statusCode).toBe(200);
      const data = response.json() as DocumentRead;
      expect(data.linkContext).toMatch(/^[a-f0-9]{64}$/u);
      expect(data.linkContext).not.toBe(a);
      expect(data.linkContext).not.toBe(b);
      expect(data.data.map(item => item.id)).toEqual([id]);
      return data;
    };
    const submit = (body: Record<string, unknown> | Link[]) =>
      app.inject({ method: 'PUT', url: linkUrl, payload: body });
    const search = (expectedLinkContext?: string) => app.inject({ method: 'GET',
      url: '/api/v1/transactions?' + new URLSearchParams({
        accountId: 'account-1', startDate: '2026-10-01', endDate: '2026-10-31',
        ...(expectedLinkContext ? { expectedLinkContext } : {}),
      }).toString(),
    });
    // The test deliberately clones document UUID, bytes and metadata into another synthetic
    // budget. The adapter likewise has identical account/transaction IDs in both budgets.
    const cloneToB = async () => {
      expect((await switchTo(b)).statusCode).toBe(200);
      const bDirectory = manager.getStateDirectory();
      await copyFile(join(aDirectory, 'documents-index.json'), join(bDirectory, 'documents-index.json'));
      await cp(join(aDirectory, 'documents'), join(bDirectory, 'documents'), { recursive: true });
      return bDirectory;
    };
    const restart = async () => { await app.close(); app = await start(); };
    const linksOnDisk = async (directory: string) => (await readDocumentIndex(directory)).documents[0]?.links;
    return { a, b, aDirectory, id, list, submit, search, cloneToB, switchTo, restart, linksOnDisk, reads, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

describe('opt-in document link context and conditional writes', () => {
  it('rejects stale reads and writes in a cloned budget and after switching back', async () => {
    const f = await fixture();
    try {
      expect((await f.submit([first])).statusCode).toBe(200); // legacy compatibility
      const reviewed = await f.list();
      expect(reviewed.data[0]?.links).toEqual([first]);
      expect((await f.search(reviewed.linkContext)).statusCode).toBe(200);
      const stale = { expectedLinkContext: reviewed.linkContext, expectedLinks: [first], links: [first, second] };
      const bDirectory = await f.cloneToB();
      const inB = await f.list();
      expect(inB.data).toEqual(reviewed.data);
      expect(inB.linkContext).not.toBe(reviewed.linkContext);
      f.reads.length = 0;
      for (const response of [await f.search(reviewed.linkContext), await f.submit(stale)]) {
        expect(response.statusCode).toBe(409);
        expect(response.json().error.code).toBe('DOCUMENT_LINK_CONTEXT_CHANGED');
        expect(response.body).not.toContain(reviewed.linkContext);
        expect(response.body).not.toContain(inB.linkContext);
      }
      expect(f.reads).toEqual([]);
      expect(await f.linksOnDisk(bDirectory)).toEqual([first]);
      expect((await f.switchTo(f.a)).statusCode).toBe(200);
      const returned = await f.list();
      expect(returned.linkContext).not.toBe(reviewed.linkContext);
      expect(returned.data).toEqual(reviewed.data);
      f.reads.length = 0;
      expect((await f.submit(stale)).statusCode).toBe(409);
      expect((await f.search(reviewed.linkContext)).statusCode).toBe(409);
      expect(f.reads).toEqual([]);
      expect(await f.linksOnDisk(f.aDirectory)).toEqual([first]);
      expect((await f.submit({ ...stale, expectedLinkContext: returned.linkContext })).statusCode).toBe(200);
      expect(await f.linksOnDisk(f.aDirectory)).toEqual([first, second]);
      expect(await f.linksOnDisk(bDirectory)).toEqual([first]);
    } finally { await f.cleanup(); }
  });

  it('preserves both appends by rejecting a concurrent write from the same old list', async () => {
    const f = await fixture();
    try {
      expect((await f.submit([first])).statusCode).toBe(200);
      const snapshot = await f.list();
      const common = { expectedLinkContext: snapshot.linkContext, expectedLinks: [first] };
      const [left, right] = await Promise.all([
        f.submit({ ...common, links: [first, second] }),
        f.submit({ ...common, links: [first, third] }),
      ]);
      expect([left.statusCode, right.statusCode].sort((a, b) => a - b)).toEqual([200, 409]);
      const loser = left.statusCode === 409 ? left : right;
      expect(loser.json().error.code).toBe('DOCUMENT_LINKS_CHANGED');
      const committed = left.statusCode === 200 ? second : third;
      const pending = left.statusCode === 200 ? third : second;
      expect(await f.linksOnDisk(f.aDirectory)).toEqual([first, committed]);
      const fresh = await f.list();
      expect(fresh.data[0]?.links).toEqual([first, committed]);
      expect((await f.submit({ expectedLinkContext: fresh.linkContext,
        expectedLinks: fresh.data[0]!.links, links: [...fresh.data[0]!.links, pending] })).statusCode).toBe(200);
      expect(await f.linksOnDisk(f.aDirectory)).toEqual([first, committed, pending]);
      const unavailable = { ...third, transactionId: 'not-a-canonical-transaction' };
      const latest = await f.list();
      const invalid = await f.submit({ expectedLinkContext: latest.linkContext,
        expectedLinks: latest.data[0]!.links, links: [...latest.data[0]!.links, unavailable] });
      expect(invalid.statusCode).toBe(409);
      expect(invalid.json().error.code).toBe('TRANSACTION_LINK_NOT_VERIFIED');
      expect(await f.linksOnDisk(f.aDirectory)).toEqual([first, committed, pending]);
    } finally { await f.cleanup(); }
  });

  it('keeps the context for an unchanged budget but expires it on a new app instance', async () => {
    const f = await fixture();
    try {
      const initial = await f.list();
      expect((await f.switchTo(f.a)).statusCode).toBe(200);
      expect((await f.list()).linkContext).toBe(initial.linkContext);
      expect((await f.search(initial.linkContext)).statusCode).toBe(200);
      await f.restart();
      const fresh = await f.list();
      expect(fresh.linkContext).not.toBe(initial.linkContext);
      const stale = await f.submit({ expectedLinkContext: initial.linkContext, expectedLinks: [], links: [first] });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('DOCUMENT_LINK_CONTEXT_CHANGED');
      expect(await f.linksOnDisk(f.aDirectory)).toEqual([]);
      expect((await f.submit({ expectedLinkContext: 'malformed', expectedLinks: [], links: [first] })).statusCode).toBe(400);
      for (const malformed of [
        { expectedLinkContext: fresh.linkContext, links: [first] },
        { expectedLinkContext: fresh.linkContext, expectedLinks: [], links: [first], extra: true },
        { expectedLinkContext: fresh.linkContext, expectedLinks: Array<Link>(101).fill(first), links: [first] },
      ]) expect((await f.submit(malformed)).statusCode).toBe(400);
      expect((await f.search('malformed')).statusCode).toBe(400);
      expect(await f.linksOnDisk(f.aDirectory)).toEqual([]);
      expect((await f.search()).statusCode).toBe(200); // unbound legacy search remains available
      expect((await f.submit({ expectedLinkContext: fresh.linkContext, expectedLinks: [], links: [first] })).statusCode).toBe(200);
    } finally { await f.cleanup(); }
  });
});
