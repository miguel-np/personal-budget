import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BudgetTransaction } from '@personal-budget/finance-core';
import { ActualBudgetAdapter } from '../src/actual-budget-adapter.js';
import type { ActualApiContract, ActualBudgetFileRecord, ActualRemoteBudgetRecord } from '../src/actual-api-contract.js';

const input = { name: 'Presupuesto sintético', currency: 'EUR' };
const file = 'f'.repeat(32);
const group = 'a'.repeat(32);
function fixture() {
  let local: readonly ActualBudgetFileRecord[] = [];
  let remote: readonly ActualRemoteBudgetRecord[] = [];
  let currency: string | undefined;
  const query = { filter: () => query, select: () => query, limit: () => query };
  const api = {
    init: vi.fn(async () => {}), downloadBudget: vi.fn(async () => {}), sync: vi.fn(async () => {}), shutdown: vi.fn(async () => {}), shutdownWithoutBudgetSync: vi.fn(async () => {}),
    getBudgets: vi.fn(async () => [...local, ...remote.map(row => ({ name: row.name, cloudFileId: row.fileId, groupId: row.groupId, state: 'remote' }))]),
    getRemoteBudgets: vi.fn(async () => remote), verifySingleUserServer: vi.fn(async () => {}),
    runImport: vi.fn(async (name: string, callback: () => Promise<void>) => {
      await callback();
      local = [{ id: 'local-budget-1', name, cloudFileId: file, groupId: group }];
      remote = [{ fileId: file, groupId: group, name, deleted: false }];
    }),
    setPreference: vi.fn(async (_id: 'defaultCurrencyCode', value: string) => { currency = value; }),
    getPreferences: vi.fn(async () => ({ ...(currency ? { defaultCurrencyCode: currency } : {}) })),
    getAccounts: vi.fn(async () => []),
    getCategories: vi.fn(async () => [{ id: 'income', name: 'Income', group_id: 'incoming', is_income: true }, { id: 'starting', name: 'Starting Balances', group_id: 'incoming', is_income: true }]),
    q: () => query, aqlQuery: vi.fn(async () => ({ data: [] as BudgetTransaction[] })),
    getTransactions: vi.fn(async () => []),
    importTransactions: vi.fn(async () => ({ added: [], updated: [], errors: [] })),
  } satisfies ActualApiContract;
  const adapter = new ActualBudgetAdapter({ serverURL: 'http://127.0.0.1:5006', password: 'synthetic-only', dataDir: join(tmpdir(), 'pb-first-budget-synthetic') }, api);
  return { adapter, api, setRemote: (value: readonly ActualRemoteBudgetRecord[]) => { remote = value; }, setLocal: (value: readonly ActualBudgetFileRecord[]) => { local = value; } };
}

describe('verified first-budget SDK creation', () => {
  it('creates only after positive empty inventory and verifies explicit currency and remote identity', async () => {
    const { adapter, api } = fixture();
    await expect(adapter.inspectFirstBudgetInventory()).resolves.toBeUndefined();
    await expect(adapter.createFirstBudget(input)).resolves.toMatchObject({ cloudFileId: file, syncId: group, name: input.name, currency: 'EUR' });
    expect(api.runImport).toHaveBeenCalledOnce();
    expect(api.setPreference).toHaveBeenCalledExactlyOnceWith('defaultCurrencyCode', 'EUR');
    expect(api.sync).toHaveBeenCalledOnce();
    await adapter.closeWithoutBudgetSync();
  });
  it('rejects remote-only or local-unsynced inventory without a write', async () => {
    const { adapter, api, setRemote, setLocal } = fixture();
    setRemote([{ fileId: file, groupId: group, name: 'Existing', deleted: false }]);
    await expect(adapter.createFirstBudget(input)).rejects.toMatchObject({ code: 'BUDGET_CREATION_NOT_EMPTY' });
    setRemote([]);
    setLocal([{ id: 'local-unsynced', name: 'Uncertain' }]);
    await expect(adapter.createFirstBudget(input)).rejects.toMatchObject({ code: 'BUDGET_CREATION_NOT_EMPTY' });
    expect(api.runImport).not.toHaveBeenCalled();
    await adapter.closeWithoutBudgetSync();
  });
  it('requires verified single-user administrator mode before reading inventory or creating a budget', async () => {
    const { adapter, api } = fixture();
    api.verifySingleUserServer.mockRejectedValueOnce(new Error('private upstream details'));
    await expect(adapter.createFirstBudget(input)).rejects.toMatchObject({ code: 'BUDGET_CREATION_UNAVAILABLE' });
    expect(api.getBudgets).not.toHaveBeenCalled();
    expect(api.getRemoteBudgets).not.toHaveBeenCalled();
    expect(api.runImport).not.toHaveBeenCalled();
    await adapter.closeWithoutBudgetSync();
  });
  it('does not confuse a failed remote listing with confirmed emptiness', async () => {
    const { adapter, api } = fixture();
    api.getRemoteBudgets.mockRejectedValueOnce(new Error('private upstream details'));
    await expect(adapter.createFirstBudget(input)).rejects.toMatchObject({ code: 'BUDGET_CREATION_UNAVAILABLE' });
    expect(api.runImport).not.toHaveBeenCalled();
    await adapter.closeWithoutBudgetSync();
  });
  it('reports uncertainty without repeating runImport if upload resolves but durable remote identity is absent', async () => {
    const { adapter, api } = fixture();
    api.runImport.mockImplementationOnce(async (_name, callback) => { await callback(); });
    await expect(adapter.createFirstBudget(input)).rejects.toMatchObject({ code: 'BUDGET_CREATION_UNCERTAIN' });
    expect(api.runImport).toHaveBeenCalledOnce();
    expect(api.sync).not.toHaveBeenCalled();
    await adapter.closeWithoutBudgetSync();
  });
  it('does not confirm a new book containing an unexpected visible ledger row or a changed SDK category inventory', async () => {
    const first = fixture();
    first.api.aqlQuery.mockResolvedValueOnce({ data: [{ id: 'orphan', account: 'orphan', date: '2026-01-01', amount: 1 }] });
    await expect(first.adapter.createFirstBudget(input)).rejects.toMatchObject({ code: 'BUDGET_CREATION_UNCERTAIN' });
    expect(first.api.runImport).toHaveBeenCalledOnce();
    await first.adapter.closeWithoutBudgetSync();
    const second = fixture();
    second.api.getCategories.mockResolvedValueOnce([{ id: 'income', name: 'Different', group_id: 'incoming', is_income: true }]);
    await expect(second.adapter.createFirstBudget(input)).rejects.toMatchObject({ code: 'BUDGET_CREATION_UNCERTAIN' });
    expect(second.api.runImport).toHaveBeenCalledOnce();
    await second.adapter.closeWithoutBudgetSync();
  });

});

it('additional creation must preserve all existing server identities and reject duplicate names', async () => {
  const { adapter, api, setRemote, setLocal } = fixture();
  const previous = [{ fileId: 'original', groupId: 'original-group', name: 'Anterior', deleted: false, encryptKeyId: null }];
  setRemote(previous);
  await expect(adapter.createAdditional({ ...input, name: 'anterior' }, previous)).rejects.toThrow();
  expect(api.runImport).not.toHaveBeenCalled();
  api.runImport.mockImplementationOnce(async (name, create) => {
    await create();
    setRemote([...previous, { fileId: file, groupId: group, name, deleted: false }]);
    setLocal([{ id: 'new-local', name, cloudFileId: file, groupId: group }]);
  });
  await expect(adapter.createAdditional(input, previous)).resolves.toMatchObject({ name: input.name, cloudFileId: file });
  expect(api.runImport).toHaveBeenCalledOnce();
  await adapter.closeWithoutBudgetSync();
});
