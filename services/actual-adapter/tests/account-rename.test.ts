import { expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActualApiContract } from '../src/actual-api-contract.js';
import { ActualBudgetAdapter } from '../src/actual-budget-adapter.js';
import { readAccountRenameReview, writeAccountRename } from '../src/account-rename.js';

function setup() {
  const accounts = [
    { id: 'target', name: 'Antes', closed: true, offbudget: true, currency: 'EUR', account_group_id: 'group', balance_current: 123 },
    { id: 'another', name: 'ＣＡＦÉ', closed: true, offbudget: false, currency: 'EUR', account_group_id: null, balance_current: 5 },
  ];
  const updateAccount = vi.fn(async (id: string, fields: { name: string }) => {
    const target = accounts.find(row => row.id === id);
    if (target) target.name = fields.name;
  });
  const sync = vi.fn(async () => {});
  const api = { init: async () => {}, downloadBudget: async () => {}, shutdown: async () => {}, sync, getAccounts: async () => accounts, updateAccount } as unknown as ActualApiContract;
  const input = { accountId: 'target', name: 'Después' };
  return { accounts, api, input, sync, updateAccount };
}

test('renames even a closed account with name only; verifies identity and stable metadata, not changed balance', async () => {
  const { accounts, api, input, updateAccount } = setup();
  const review = await readAccountRenameReview(api, input);
  expect(review.receipt).toEqual({ id: 'target', previousName: 'Antes', name: 'Después', closed: true, offBudget: true, currencyCode: 'EUR' });
  await expect(writeAccountRename(api, input, review.snapshot, async () => { accounts[0]!.balance_current = 999; })).resolves.toEqual(review.receipt);
  expect(updateAccount).toHaveBeenCalledExactlyOnceWith('target', { name: 'Después' });
  const noOp = await readAccountRenameReview(api, input);
  await expect(writeAccountRename(api, input, noOp.snapshot, async () => {})).resolves.toEqual(noOp.receipt);
  expect(updateAccount).toHaveBeenCalledTimes(1);
});

test('rejects duplicate normalized names, missing targets and invalid controls before writes', async () => {
  const { api, input, updateAccount } = setup();
  await expect(readAccountRenameReview(api, { ...input, name: 'café' })).rejects.toMatchObject({ code: 'ACCOUNT_NAME_EXISTS' });
  await expect(readAccountRenameReview(api, { ...input, accountId: 'missing' })).rejects.toMatchObject({ code: 'TARGET_NOT_AVAILABLE' });
  await expect(readAccountRenameReview(api, { ...input, name: 'Test\u200b' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(updateAccount).not.toHaveBeenCalled();
});

test.each(['name', 'closed', 'offbudget', 'currency', 'account_group_id'] as const)('rejects stale reviewed %s, no write', async field => {
  const { accounts, api, input, updateAccount, sync } = setup();
  const review = await readAccountRenameReview(api, input);
  Object.assign(accounts[0]!, { [field]: typeof accounts[0]![field] === 'boolean' ? !accounts[0]![field] : field === 'currency' ? 'USD' : 'different' });
  await expect(writeAccountRename(api, input, review.snapshot, sync)).rejects.toMatchObject({ code: 'ACCOUNT_REVIEW_REQUIRED' });
  expect(updateAccount).not.toHaveBeenCalled();
});

test('write and readback uncertainty never replays the SDK; fresh review is mandatory', async () => {
  const { accounts, api, input, updateAccount, sync } = setup();
  const review = await readAccountRenameReview(api, input);
  updateAccount.mockRejectedValueOnce(new Error('timeout'));
  await expect(writeAccountRename(api, input, review.snapshot, sync)).rejects.toMatchObject({ code: 'ACCOUNT_RENAME_UNCERTAIN' });
  expect(updateAccount).toHaveBeenCalledTimes(1);
  await expect(writeAccountRename(api, input, review.snapshot, async () => { accounts[0]!.closed = false; })).rejects.toMatchObject({ code: 'ACCOUNT_RENAME_UNCERTAIN' });
  expect(updateAccount).toHaveBeenCalledTimes(2);
});

test('adapter serializes two reviewed names and rejects a normalized conflict on the second account', async () => {
  const { api, updateAccount } = setup();
  const dataDir = await mkdtemp(join(tmpdir(), 'pb-account-rename-'));
  const adapter = new ActualBudgetAdapter({ serverURL: 'http://127.0.0.1:5006', budgetId: 'synthetic', dataDir }, api);
  try {
    const a = { accountId: 'target', name: 'Nuevo' };
    const b = { accountId: 'another', name: 'ＮＵＥＶＯ' };
    const first = await adapter.reviewAccountRename(a);
    const second = await adapter.reviewAccountRename(b);
    const result = await Promise.allSettled([adapter.renameAccount(a, first.snapshot), adapter.renameAccount(b, second.snapshot)]);
    expect(result).toMatchObject([{ status: 'fulfilled', value: { id: 'target' } }, { status: 'rejected', reason: { code: 'ACCOUNT_NAME_EXISTS' } }]);
    expect(updateAccount).toHaveBeenCalledExactlyOnceWith('target', { name: 'Nuevo' });
  } finally { await adapter.close(); await rm(dataDir, { recursive: true, force: true }); }
});
