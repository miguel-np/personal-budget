import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import * as sdk from '@actual-app/api';
import type { LedgerAction } from '@personal-budget/finance-core';
import { createActualApiContract } from '../src/create-actual-api-contract.js';
import { prepareAction } from '../src/management.js';

// Offline SDK, synthetic data and a disposable cache only. No configured server.
test('SDK ledger actions preserve balances and verify writes in an isolated budget', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'pb-ledger-'));
  const api = createActualApiContract({ ...sdk, init: () => sdk.init({ dataDir }) });
  const run = async (input: LedgerAction) => {
    const preview = await prepareAction(api, input);
    const plan = await prepareAction(api, input);
    expect(plan.snapshot).toBe(preview.snapshot);
    await plan.write();
    expect(await plan.verify(), input.action).toBe(true);
  };
  await api.init({ dataDir, serverURL: 'http://127.0.0.1:5006' });
  try {
    await sdk.runImport('Synthetic', async () => { await sdk.setPreference('defaultCurrencyCode', 'EUR'); });
    const create = (name: string) => sdk.createAccount({ name, offbudget: false }, 0);
    const account = await create('First');
    const destination = await create('Second');
    const empty = await create('Empty');
    await expect(prepareAction(api, { action: 'close-account', id: empty })).rejects.toThrow();
    await expect(prepareAction({ ...api, bankConnection: async () => ({ source: 'simpleFin', account: 'linked', lastSync: null, status: null }) },
      { action: 'remove-empty-account', id: empty })).rejects.toThrow('vinculada');
    await run({ action: 'remove-empty-account', id: empty });
    const date = new Date().toISOString().slice(0, 10);
    await sdk.addTransactions(account, [-123,-123,-345,-456].map(amount => ({ amount, date, notes: 'test' })));
    const read = () => sdk.getTransactions(account, date, date);
    const rows = await read();
    const [first, second] = rows.filter(row => row.amount === -123);
    const entry = (amount: number) => ({ id: rows.find(row => row.amount === amount)!.id, amount, account, date });
    await expect(prepareAction(api, { action: 'remove-empty-account', id: account })).rejects.toThrow();
    await run({ action: 'merge-entries', ...entry(-123), destination: second!.id });
    await run({ action: 'move-entry', ...entry(-345), destination });
    await run({ action: 'delete-entry', ...entry(-456) });
    const group = await sdk.createCategoryGroup({ name: 'Expense', hidden: false });
    const category = await sdk.createCategory({ name: 'Food', group_id: group, is_income: false, hidden: false });
    const spare = await sdk.createCategory({ name: 'Unused', group_id: group, is_income: false, hidden: false });
    await run({ action: 'delete-category', id: spare });
    await run({ action: 'delete-payee', id: await sdk.createPayee({ name: 'Unused' }) });
    await run({ action: 'delete-group', id: await sdk.createCategoryGroup({ name: 'Unused', hidden: false }) });
    await run({ action: 'delete-account-group', id: await sdk.createAccountGroup({ name: 'Unused' }) });
    await run({ action: 'hide-category', id: category });
    await run({ action: 'show-category', id: category });
    await run({ action: 'carryover', id: category, month: date.slice(0,7), enabled: true });
    const remaining = (await read())[0]!;
    expect([first!.id,second!.id]).toContain(remaining.id);
    const split = { action: 'split-entry', id: remaining.id, amount: -123, account, date } as const;
    await expect(prepareAction(api, { ...split, parts: [{ category, amount: -1 }, { category, amount: -1 }] })).rejects.toThrow();
    await run({ ...split, parts: [{ category, amount: -23 }, { category, amount: -100 }] });
    await expect(prepareAction(api, { action: 'delete-entry', id: remaining.id, amount: -123, account, date })).rejects.toThrow();
    await expect(prepareAction(api, { action: 'delete-category', id: category })).rejects.toThrow();
    const child = (await read())[0]!.subtransactions![0]!;
    await run({ action: 'undo-split', account, date, id: child.id, parent: remaining.id, amount: child.amount });
    expect((await read())[0]!.amount).toBe(-123);
    const third = await create('Third');
    const transferPayee = (await sdk.getPayees()).find(item => item.transfer_acct === destination)!;
    await sdk.addTransactions(account, [{ amount: -700, date, payee: transferPayee.id }], { runTransfers: true });
    const leg = (await read()).find(item => item.transfer_id)!;
    const transfer = { account, date, id: leg.id, amount: -700 };
    await run({ action: 'redirect-transfer', ...transfer, destination: third });
    await run({ action: 'reverse-transfer', ...transfer });
    expect(await sdk.getAccountBalance(third, new Date('9999-12-31T12:00:00'))).toBe(-700);
    await run({ action: 'close-account', id: account, destination });
    expect(await sdk.getAccountBalance(destination, new Date('9999-12-31T12:00:00'))).toBe(232);
    await run({ action: 'create-payee', name: 'Café' });
    await run({ action: 'create-account-group', name: 'Bank' });
    await run({ action: 'assign-account-group', id: destination, destination: (await sdk.getAccountGroups())[0]!.id });
    await run({ action: 'create-rule', name: 'coffee', destination: category });
    const rule = (await sdk.getRules()).find(item => item.conditions[0]?.value === 'coffee')!;
    const exact = { action: 'create-rule', name: 'Coffee House', destination: category, exact: true } as const;
    await expect(prepareAction(api, exact)).rejects.toThrow('reglas');
    await run({ action: 'delete-rule', id: rule.id });
    await run(exact);
    const saved = (await sdk.getRules()).find(item => item.conditions[0]?.value === exact.name)!;
    expect(saved.conditions[0]?.op).toBe('is');
    const imported = await sdk.importTransactions(destination, [
      { account: destination, date, amount: -101, imported_payee: exact.name, imported_id: 'exact' },
      { account: destination, date, amount: -102, imported_payee: exact.name + ' Extra', imported_id: 'longer' },
    ], { payeeNameNormalization: 'original' });
    expect(imported.errors).toHaveLength(0);
    const entries = await sdk.getTransactions(destination, date, date);
    expect(entries.find(row => row.imported_id === 'exact')?.category).toBe(category);
    expect(entries.find(row => row.imported_id === 'longer')!.category).toBeFalsy();
    await run({ action: 'delete-rule', id: saved.id });
    await run({ action: 'create-schedule', name: 'Monthly', id: destination, date: (Number(date.slice(0,4)) + 1) + '-01-03',
      destination: (await sdk.getPayees()).find(row => row.name === 'Café')!.id, amount: -300, automatic: false });
    await run({ action: 'delete-schedule', id: (await sdk.getSchedules())[0]!.id });
  } finally { await sdk.shutdown(); await rm(dataDir, { recursive: true, force: true }); }
}, 30000);
