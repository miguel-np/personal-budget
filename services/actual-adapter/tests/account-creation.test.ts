import { describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BudgetTransaction } from '@personal-budget/finance-core';
import type { ActualAccountRecord, ActualApiContract } from '../src/actual-api-contract.js';
import { ActualBudgetAdapter } from '../src/actual-budget-adapter.js';

const now = new Date();
const today = [now.getFullYear().toString().padStart(4, '0'), (now.getMonth() + 1).toString().padStart(2, '0'), now.getDate().toString().padStart(2, '0')].join('-');
const input = { name: 'Banco sintético', offBudget: false, openingBalanceMinor: -1234, openingDate: '2025-01-02', currency: 'EUR' };
function fixture() {
  const accounts: ActualAccountRecord[] = [];
  let rows: (BudgetTransaction & { starting_balance_flag: boolean })[] = [];
  const query = { filter: () => query, select: () => query, limit: () => query };
  const api = {
    init: vi.fn(async () => {}), downloadBudget: vi.fn(async () => {}), sync: vi.fn(async () => {}), shutdown: vi.fn(async () => {}),
    getAccounts: vi.fn(async () => [...accounts]), getCategories: vi.fn(async () => []),
    getPreferences: vi.fn(async () => ({ defaultCurrencyCode: 'EUR' })),
    createAccount: vi.fn(async (account: {name: string; offbudget: boolean}, initialBalance: number) => {
      accounts.push({ id: 'new-account', ...account, closed: false });
      if (initialBalance !== 0) rows.push({ id: 'opening-transaction', account: 'new-account', date: today, amount: initialBalance, cleared: true, starting_balance_flag: true });
      return 'new-account';
    }),
    q: () => query, aqlQuery: vi.fn(async () => ({ data: rows })),
    updateTransaction: vi.fn(async (id: string, fields: { date?: string }) => {
      rows = rows.map(row => row.id === id ? { ...row, date: fields.date ?? row.date } : row);
    }),
    getTransactions: vi.fn(async () => rows), importTransactions: vi.fn(async () => ({ added: [], updated: [], errors: [] })),
  } satisfies ActualApiContract;
  const adapter = new ActualBudgetAdapter({ serverURL: 'http://127.0.0.1:5006', budgetId: 'synthetic', dataDir: join(tmpdir(), 'pb-create-account-tests') }, api);
  return { adapter, api, accounts, setRows: (value: typeof rows) => { rows = value; } };
}

describe('safe account creation', () => {
  it('creates exactly one account and moves only its flagged opening transaction to the reviewed date', async () => {
    const { adapter, api } = fixture();
    await expect(adapter.createAccount(input)).resolves.toEqual({ id: 'new-account', ...input });
    expect(api.createAccount).toHaveBeenCalledExactlyOnceWith({ name: input.name, offbudget: false }, -1234);
    expect(api.updateTransaction).toHaveBeenCalledExactlyOnceWith('opening-transaction', { date: input.openingDate });
    expect(api.sync.mock.calls.length).toBeGreaterThanOrEqual(2);
    await adapter.close();
  });
  it('creates zero balance without a transaction or date update', async () => {
    const { adapter, api } = fixture();
    await expect(adapter.createAccount({ ...input, openingBalanceMinor: 0 })).resolves.toMatchObject({ openingBalanceMinor: 0 });
    expect(api.updateTransaction).not.toHaveBeenCalled();
    await adapter.close();
  });
  it('rejects duplicate normalized names including closed accounts before a write', async () => {
    const { adapter, api, accounts } = fixture();
    accounts.push({ id: 'existing', name: '  BANCO  SINTÉTICO  ', closed: true });
    await expect(adapter.createAccount(input)).rejects.toMatchObject({ code: 'ACCOUNT_NAME_EXISTS' });
    expect(api.createAccount).not.toHaveBeenCalled();
    await adapter.close();
  });
  it('rejects integer amounts that cannot survive the SDK decimal roundtrip and conflicting explicit currency', async () => {
    const { adapter, api } = fixture();
    const imprecise = Array.from({ length: 10 }, (_, index) => Number.MAX_SAFE_INTEGER - index).find(amount => Math.round(amount / 100 * 100) !== amount);
    expect(imprecise).toBeDefined();
    await expect(adapter.createAccount({ ...input, openingBalanceMinor: imprecise! })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    api.getPreferences.mockResolvedValueOnce({ defaultCurrencyCode: 'GBP' });
    await expect(adapter.createAccount(input)).rejects.toMatchObject({ code: 'ACCOUNT_CURRENCY_CHANGED' });
    expect(api.createAccount).not.toHaveBeenCalled();
    await adapter.close();
  });
  it('does not edit an ambiguous or unexpected starting transaction', async () => {
    const { adapter, api, setRows } = fixture();
    setRows([{ id: 'unrelated', account: 'new-account', date: today, amount: -1234, cleared: true, starting_balance_flag: true }]);
    await expect(adapter.createAccount(input)).rejects.toMatchObject({ code: 'ACCOUNT_CREATION_UNCERTAIN' });
    expect(api.updateTransaction).not.toHaveBeenCalled();
    expect(api.createAccount).toHaveBeenCalledOnce();
    await adapter.close();
  });
});
