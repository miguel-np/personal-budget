import { expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActualApiContract } from '../src/actual-api-contract.js';
import { ActualBudgetAdapter } from '../src/actual-budget-adapter.js';
import { readReopenReview, writeAccountReopen } from '../src/account-reopen.js';

function setup() {
  const account = { id: 'target', name: 'Ficticia', closed: true, offbudget: true, currency: 'EUR', account_group_id: 'group', balance_current: 123 };
  const accounts = [account];
  const reopenAccount = vi.fn(async (id: string) => { if (id === account.id) account.closed = false; });
  const sync = vi.fn(async () => {});
  const api = { init: async () => {}, downloadBudget: async () => {}, shutdown: async () => {}, sync, getAccounts: async () => accounts, reopenAccount } as unknown as ActualApiContract;
  return { account, accounts, api, sync, reopenAccount };
}

test('reopens exactly one closed account preserving identity and metadata without a balance CAS', async () => {
  const { account, api, reopenAccount } = setup();
  const review = await readReopenReview(api, account.id);
  expect(review.receipt).toEqual({ id: account.id, name: account.name, closed: true, offBudget: true, currencyCode: 'EUR' });
  await expect(writeAccountReopen(api, account.id, review.snapshot, async () => { account.balance_current = 999; })).resolves.toEqual({ ...review.receipt, closed: false });
  expect(reopenAccount).toHaveBeenCalledExactlyOnceWith(account.id);
  await expect(readReopenReview(api, account.id)).rejects.toMatchObject({ code: 'ACCOUNT_ALREADY_OPEN' });
  expect(reopenAccount).toHaveBeenCalledTimes(1);
});

test('rejects missing target, duplicate ID, malformed state, and unsupported SDK before mutation', async () => {
  const { account, accounts, api, reopenAccount } = setup();
  await expect(readReopenReview(api, 'missing')).rejects.toMatchObject({ code: 'TARGET_NOT_AVAILABLE' });
  accounts.push({ ...account });
  await expect(readReopenReview(api, account.id)).rejects.toThrow();
  accounts.pop();
  Object.assign(account, { closed: undefined });
  await expect(readReopenReview(api, account.id)).rejects.toThrow();
  const { reopenAccount: unsupportedMethod, ...unsupportedApi } = api;
  void unsupportedMethod;
  await expect(readReopenReview(unsupportedApi, account.id)).rejects.toMatchObject({ code: 'UPSTREAM_FAILURE' });
  expect(reopenAccount).not.toHaveBeenCalled();
});

test.each(['name', 'offbudget', 'currency', 'account_group_id'] as const)('rejects stale reviewed %s, no write', async field => {
  const { account, api, reopenAccount, sync } = setup();
  const review = await readReopenReview(api, account.id);
  Object.assign(account, { [field]: typeof account[field] === 'boolean' ? !account[field] : field === 'currency' ? 'USD' : 'different' });
  await expect(writeAccountReopen(api, account.id, review.snapshot, sync)).rejects.toMatchObject({ code: 'ACCOUNT_REVIEW_REQUIRED' });
  expect(reopenAccount).not.toHaveBeenCalled();
});

test.each(['write-error', 'sync-error', 'still-closed', 'lost-id', 'changed-metadata'] as const)('uncertain %s is never retried automatically', async failure => {
  const { account, accounts, api, reopenAccount } = setup();
  const review = await readReopenReview(api, account.id);
  if (failure === 'write-error') reopenAccount.mockImplementationOnce(async () => { account.closed = false; throw new Error('timeout'); });
  if (failure === 'still-closed') reopenAccount.mockImplementationOnce(async () => {});
  await expect(writeAccountReopen(api, account.id, review.snapshot, async () => {
    if (failure === 'sync-error') throw new Error('sync');
    if (failure === 'lost-id') accounts.pop();
    if (failure === 'changed-metadata') account.offbudget = false;
  })).rejects.toMatchObject({ code: 'ACCOUNT_REOPEN_UNCERTAIN' });
  expect(reopenAccount).toHaveBeenCalledTimes(1);
});

test('adapter serializes two confirmations and rejects already open second request', async () => {
  const { account, api, reopenAccount } = setup();
  const dataDir = await mkdtemp(join(tmpdir(), 'pb-account-reopen-'));
  const adapter = new ActualBudgetAdapter({ serverURL: 'http://127.0.0.1:5006', budgetId: 'synthetic', dataDir }, api);
  try {
    const review = await adapter.reviewAccountReopen(account.id);
    const results = await Promise.allSettled([adapter.reopenAccount(account.id, review.snapshot), adapter.reopenAccount(account.id, review.snapshot)]);
    expect(results).toMatchObject([{ status: 'fulfilled', value: { id: account.id, closed: false } }, { status: 'rejected', reason: { code: 'ACCOUNT_ALREADY_OPEN' } }]);
    expect(reopenAccount).toHaveBeenCalledExactlyOnceWith(account.id);
  } finally { await adapter.close(); await rm(dataDir, { recursive: true, force: true }); }
});
