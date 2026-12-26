import { describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import type { BudgetTransaction } from '@personal-budget/finance-core';
import { ActualBudgetAdapter } from '../src/actual-budget-adapter.js';
import type { ActualApiContract } from '../src/actual-api-contract.js';

const config = { serverURL: 'http://127.0.0.1:5006', dataDir: resolve(tmpdir(), 'personal-budget-authoritative-balance-tests'), budgetId: 'synthetic-budget' };
function createApi(overrides: Partial<ActualApiContract> = {}): ActualApiContract {
  return {
    init: vi.fn(async () => undefined), downloadBudget: vi.fn(async () => undefined),
    sync: vi.fn(async () => undefined), shutdown: vi.fn(async () => undefined),
    getAccounts: vi.fn(async () => [{ id: 'account-1', name: 'Cuenta', closed: false, offbudget: false, balance_current: 1200 }]),
    getCategories: vi.fn(async () => []),
    getTransactions: vi.fn(async () => [] as readonly BudgetTransaction[]),
    importTransactions: vi.fn(async () => ({ errors: [], added: [], updated: [] })),
    ...overrides,
  };
}

describe('Authoritative ledger account balances', () => {
  it('uses the official ledger balance for every account, with one common cutoff and serialized reads', async () => {
    const accounts = [
      { id: 'zero', name: 'Zero', closed: false, balance_current: 9999 },
      { id: 'negative', name: 'Negative', closed: false, balance_current: 9999 },
      { id: 'positive', name: 'Positive', closed: false, balance_current: null },
      { id: 'closed', name: 'Closed', closed: true, balance_current: 9999 },
      { id: 'failed', name: 'Failed', closed: false, balance_current: 9999 },
      { id: 'invalid', name: 'Invalid', closed: false, balance_current: 9999 },
      { id: 'unsafe', name: 'Unsafe', closed: false, balance_current: 9999 },
      { id: 'fractional', name: 'Fractional', closed: false, balance_current: 9999 },
    ];
    let active = 0;
    let maximum = 0;
    const getAccountBalance = vi.fn(async (id: string, cutoff?: Date) => {
      if (!cutoff) throw new Error('Ledger cutoff required by synthetic fixture.');
      active += 1;
      maximum = Math.max(maximum, active);
      try {
        await Promise.resolve();
        if (id === 'failed') throw new Error('private upstream detail');
        return ({ zero: 0, negative: -1250, positive: 11095, closed: 0, invalid: Number.NaN, unsafe: Number.MAX_SAFE_INTEGER + 1, fractional: 0.1 } as Record<string, number>)[id]!;
      } finally { active -= 1; }
    });
    const api = Object.assign(createApi({ getAccounts: vi.fn(async () => accounts) }), { getAccountBalance });
    const adapter = new ActualBudgetAdapter(config, api);
    try {
      const result = await adapter.listAccounts();
      expect(result.map(item => [item.id, item.currentBalanceMinor])).toEqual([
        ['zero', 0], ['negative', -1250], ['positive', 11095], ['closed', 0], ['failed', null], ['invalid', null], ['unsafe', null], ['fractional', null],
      ]);
      expect(result.find(item => item.id === 'closed')?.closed).toBe(true);
      expect(api.getAccounts).toHaveBeenCalledOnce();
      expect(getAccountBalance.mock.calls.map(([id]) => id)).toEqual(accounts.map(item => item.id));
      const cutoffs = getAccountBalance.mock.calls.map(([, cutoff]) => cutoff?.getTime());
      expect(cutoffs.every(value => Number.isFinite(value))).toBe(true);
      expect(new Set(cutoffs).size).toBe(1);
      expect(maximum).toBe(1);
      expect(api.sync).toHaveBeenCalledOnce();
    } finally { await adapter.close(); }
  });

  it('uses the same UTC civil day as planning when the SDK host has crossed local midnight', async () => {
    vi.stubEnv('TZ', 'Europe/Madrid');
    vi.setSystemTime(new Date('2026-12-26T23:15:00Z'));
    const getAccountBalance = vi.fn(async (id: string, cutoff?: Date) => id === 'account-1' && cutoff?.getDate() === 26 ? 1000 : 700);
    const adapter = new ActualBudgetAdapter(config, createApi({ getAccountBalance }));
    try {
      expect(new Date().getDate()).toBe(27);
      await expect(adapter.listAccounts()).resolves.toMatchObject([{ currentBalanceMinor: 1000 }]);
    } finally { await adapter.close(); vi.useRealTimers(); vi.unstubAllEnvs(); }
  });

  it('does not present a raw bank cache as a ledger balance when the SDK capability is missing', async () => {
    const adapter = new ActualBudgetAdapter(config, createApi());
    try {
      await expect(adapter.listAccounts()).resolves.toMatchObject([{ id: 'account-1', currentBalanceMinor: null }]);
    } finally { await adapter.close(); }
  });

});
