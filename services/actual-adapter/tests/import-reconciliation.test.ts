import { describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import type { BudgetTransaction, ImportRecord, TransactionStructureUpdate } from '@personal-budget/finance-core';
import { ActualBudgetAdapter } from '../src/actual-budget-adapter.js';
import type { ActualApiContract } from '../src/actual-api-contract.js';

function createApi(overrides: Partial<ActualApiContract> = {}): ActualApiContract {
  return {
    init: vi.fn(async () => undefined),
    downloadBudget: vi.fn(async () => undefined),
    sync: vi.fn(async () => undefined),
    shutdown: vi.fn(async () => undefined),
    getAccounts: vi.fn(async () => [{ id: 'account-1', name: 'Cuenta', closed: false, offbudget: false, balance_current: 1200 }]),
    getCategories: vi.fn(async () => [{ id: 'food', name: 'Alimentación', group_id: 'expenses', is_income: false }]),
    getTransactions: vi.fn(async () => [] as readonly BudgetTransaction[]),
    importTransactions: vi.fn(async () => ({ errors: [], added: ['new-tx'], updated: [] })),
    ...overrides,
  };
}

const config = {
  serverURL: 'http://127.0.0.1:5006',
  dataDir: resolve(tmpdir(), 'personal-budget-import-reconciliation-tests'),
  budgetId: 'budget-uuid',
};

function createAqlLookup(rows: readonly BudgetTransaction[]) {
  const query = { filter: vi.fn(), select: vi.fn(), limit: vi.fn() };
  query.filter.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  return {
    q: vi.fn(() => query as never),
    aqlQuery: vi.fn(async () => ({ data: rows })),
  };
}

describe('Actual imported transaction reconciliation', () => {
  it('skips an already imported transaction with the same stable imported_id and content', async () => {
    const row: BudgetTransaction = {
      id: 'existing-import',
      account: 'account-1',
      date: '2026-10-10',
      amount: -1_299,
      payee_name: 'Supermercado',
      imported_payee: 'Supermercado',
      imported_id: 'bank:operation-1',
    };
    const importTransactions = vi.fn(async () => ({ errors: [], added: ['unexpected-duplicate'], updated: [] }));
    const lookup = createAqlLookup([row]);
    const getTransactions = vi.fn(async () => [row]);
    const api = createApi({ ...lookup, getTransactions, importTransactions });
    const adapter = new ActualBudgetAdapter(config, api);
    const input: ImportRecord[] = [{
      date: '2026-10-10',
      amount: -1_299,
      payee_name: 'Supermercado',
      imported_payee: 'Supermercado',
      imported_id: 'bank:operation-1',
    }];

    await expect(adapter.importTransactions('account-1', input, { dryRun: false })).resolves.toEqual({
      errors: [], added: [], updated: [],
    });
    expect(lookup.aqlQuery).toHaveBeenCalledOnce();
    expect(getTransactions).not.toHaveBeenCalled();
    expect(importTransactions).not.toHaveBeenCalled();
    expect(api.sync).toHaveBeenCalledOnce();
  });

  it('uses official AQL to find the same imported_id even when its date changes', async () => {
    const row: BudgetTransaction = {
      id: 'existing-import',
      account: 'account-1',
      date: '2026-09-10',
      amount: -1_299,
      payee_name: 'Supermercado',
      imported_payee: 'Supermercado',
      imported_id: 'bank:operation-1',
    };
    const query = {
      filter: vi.fn(),
      select: vi.fn(),
      limit: vi.fn(),
    };
    query.filter.mockReturnValue(query);
    query.select.mockReturnValue(query);
    query.limit.mockReturnValue(query);
    const q = vi.fn(() => query as never);
    const aqlQuery = vi.fn(async () => ({ data: [row] }));
    const importTransactions = vi.fn(async () => ({ errors: [], added: ['unexpected-duplicate'], updated: [] }));
    const getTransactions = vi.fn(async () => [row]);
    const updateTransaction = vi.fn(async (_id: string, fields: TransactionStructureUpdate) => {
      Object.assign(row, fields);
    });
    const api = createApi({ q, aqlQuery, getTransactions, updateTransaction, importTransactions });
    const adapter = new ActualBudgetAdapter(config, api);

    await expect(adapter.importTransactions('account-1', [{
      date: '2026-10-10',
      amount: -1_299,
      payee_name: 'Supermercado',
      imported_payee: 'Supermercado',
      imported_id: 'bank:operation-1',
    }], { dryRun: false })).resolves.toEqual({ errors: [], added: [], updated: ['existing-import'] });
    expect(updateTransaction).toHaveBeenCalledWith('existing-import', { date: '2026-10-10' });

    expect(q).toHaveBeenCalledWith('transactions');
    expect(query.filter).toHaveBeenCalledWith({
      $and: [
        { account: 'account-1' },
        { $or: [{ imported_id: 'bank:operation-1' }] },
      ],
    });
    expect(query.select).toHaveBeenCalledWith([
      'id', 'account', 'date', 'amount', 'imported_payee', 'imported_id', 'category', 'notes', 'cleared',
    ]);
    expect(query.limit).toHaveBeenCalledWith(10_001);
    expect(aqlQuery).toHaveBeenCalledOnce();
    expect(getTransactions).toHaveBeenNthCalledWith(1, 'account-1', '2026-10-10', '2026-10-10');
    expect(getTransactions).toHaveBeenNthCalledWith(2, 'account-1', '2026-10-10', '2026-10-10');
    expect(importTransactions).not.toHaveBeenCalled();
  });

  it('updates the existing Actual transaction when an imported_id is re-sent with a changed category', async () => {
    const row: BudgetTransaction = {
      id: 'existing-import',
      account: 'account-1',
      date: '2026-10-10',
      amount: -1_299,
      payee_name: 'Supermercado',
      imported_payee: 'Supermercado',
      imported_id: 'bank:operation-1',
      category: null,
    };
    const updateTransaction = vi.fn(async (_id: string, fields: TransactionStructureUpdate) => {
      Object.assign(row, fields);
    });
    const lookup = createAqlLookup([row]);
    const getTransactions = vi.fn(async () => [row]);
    const importTransactions = vi.fn(async () => ({ errors: [], added: [], updated: [] }));
    const api = createApi({ ...lookup, getTransactions, updateTransaction, importTransactions });
    const adapter = new ActualBudgetAdapter(config, api);
    const input: ImportRecord[] = [{
      date: '2026-10-10',
      amount: -1_299,
      payee_name: 'Supermercado',
      imported_payee: 'Supermercado',
      category: 'food',
      imported_id: 'bank:operation-1',
    }];

    await expect(adapter.importTransactions('account-1', input, { dryRun: false })).resolves.toEqual({
      errors: [], added: [], updated: ['existing-import'],
    });
    expect(updateTransaction).toHaveBeenCalledOnce();
    expect(updateTransaction).toHaveBeenCalledWith('existing-import', { category: 'food' });
    expect(importTransactions).not.toHaveBeenCalled();
    expect(row.category).toBe('food');
    expect(api.sync).toHaveBeenCalledTimes(2);
  });

  it('fails closed without official imported-ID lookup instead of using a date-limited fallback', async () => {
    const importTransactions = vi.fn(async () => ({ errors: [], added: ['unexpected-write'], updated: [] }));
    const api = createApi({ importTransactions });
    const adapter = new ActualBudgetAdapter(config, api);

    await expect(adapter.importTransactions('account-1', [{
      date: '2026-10-10', amount: -1_299, payee_name: 'Supermercado', imported_id: 'bank:operation-1',
    },], { dryRun: false })).resolves.toMatchObject({
      errors: [expect.objectContaining({ message: expect.stringContaining('safe lookup') })],
      added: [],
      updated: [],
    });
    expect(api.getTransactions).not.toHaveBeenCalled();
    expect(importTransactions).not.toHaveBeenCalled();
  });

  it('rejects repeated imported_ids with incompatible payloads before any write', async () => {
    const importTransactions = vi.fn(async () => ({ errors: [], added: ['unexpected-write'], updated: [] }));
    const updateTransaction = vi.fn(async () => undefined);
    const api = createApi({ importTransactions, updateTransaction });
    const adapter = new ActualBudgetAdapter(config, api);
    const records: ImportRecord[] = [
      { date: '2026-10-10', amount: -1_299, payee_name: 'Supermercado', imported_id: 'bank:operation-1' },
      { date: '2026-10-10', amount: -1_499, payee_name: 'Supermercado', imported_id: 'bank:operation-1' },
    ];

    await expect(adapter.importTransactions('account-1', records, { dryRun: false })).resolves.toMatchObject({
      errors: [expect.objectContaining({ message: expect.stringContaining('different transaction data') })],
      added: [],
      updated: [],
    });
    expect(api.getTransactions).not.toHaveBeenCalled();
    expect(importTransactions).not.toHaveBeenCalled();
    expect(updateTransaction).not.toHaveBeenCalled();
  });

  it('rejects an Actual budget that already contains multiple rows for one imported_id', async () => {
    const row = (id: string): BudgetTransaction => ({
      id, account: 'account-1', date: '2026-10-10', amount: -1_299,
      payee_name: 'Supermercado', imported_payee: 'Supermercado', imported_id: 'bank:operation-1',
    });
    const importTransactions = vi.fn(async () => ({ errors: [], added: ['unexpected-write'], updated: [] }));
    const updateTransaction = vi.fn(async () => undefined);
    const lookup = createAqlLookup([row('duplicate-a'), row('duplicate-b')]);
    const api = createApi({ ...lookup, importTransactions, updateTransaction });
    const adapter = new ActualBudgetAdapter(config, api);

    await expect(adapter.importTransactions('account-1', [{
      date: '2026-10-10', amount: -1_299, payee_name: 'Supermercado', imported_id: 'bank:operation-1',
    }], { dryRun: false })).resolves.toMatchObject({
      errors: [expect.objectContaining({ message: expect.stringContaining('multiple transactions') })],
      added: [],
      updated: [],
    });
    expect(importTransactions).not.toHaveBeenCalled();
    expect(updateTransaction).not.toHaveBeenCalled();
  });

});
