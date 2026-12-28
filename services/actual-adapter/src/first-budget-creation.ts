import { normalizeCurrencyCode } from '@personal-budget/finance-core';
import { z } from 'zod';
import type { ActualApiContract, ActualBudgetFileRecord, ActualRemoteBudgetRecord } from './actual-api-contract.js';
import { ActualAdapterError } from './actual-adapter-error.js';

export const FirstBudgetInputSchema = z.object({
  name: z.string().trim().min(1).max(100).refine(name => !/[\p{Cc}\p{Cf}]/u.test(name)),
  currency: z.string().refine(value => normalizeCurrencyCode(value) === value),
}).strict();
export type FirstBudgetInput = z.infer<typeof FirstBudgetInputSchema>;
export interface FirstBudgetIdentity extends FirstBudgetInput {
  readonly cloudFileId: string;
  readonly syncId: string;
  readonly categorySignature: string;
}

type Inventory = { readonly all: readonly ActualBudgetFileRecord[]; readonly remote: readonly ActualRemoteBudgetRecord[] };

async function inventory(api: ActualApiContract): Promise<Inventory> {
  if (!api.getBudgets || !api.getRemoteBudgets || !api.verifySingleUserServer) throw new ActualAdapterError('BUDGET_CREATION_UNAVAILABLE', 'Verified local and remote inventory is required.');
  try {
    await api.verifySingleUserServer();
    const all = await api.getBudgets();
    const remote = await api.getRemoteBudgets();
    if (!Array.isArray(all) || !Array.isArray(remote)) throw new Error();
    return { all, remote };
  } catch {
    throw new ActualAdapterError('BUDGET_CREATION_UNAVAILABLE', 'Actual Budget inventory could not be verified.');
  }
}
export async function assertEmptyBudgetInventory(api: ActualApiContract): Promise<void> {
  const { all, remote } = await inventory(api);
  if (all.length || remote.length) throw new ActualAdapterError('BUDGET_CREATION_NOT_EMPTY', 'This operation requires an empty local and server budget inventory.');
}

function oneConfirmedBudget({ all, remote }: Inventory, name: string) {
  const local = all.filter(item => item.state !== 'remote');
  const echoes = all.filter(item => item.state === 'remote');
  const row = remote[0];
  const saved = local[0];
  if (local.length !== 1 || remote.length !== 1 || !row || !saved ||
      !saved.id || row.deleted !== false || row.name !== name || saved.name !== name ||
      saved.cloudFileId !== row.fileId || saved.groupId !== row.groupId || row.encryptKeyId) throw new Error();
  if (echoes.length !== 1 || echoes[0]?.cloudFileId !== row.fileId || echoes[0].groupId !== row.groupId || echoes[0].name !== name) throw new Error();
  return { cloudFileId: row.fileId, syncId: row.groupId };
}

async function verifiedContents(api: ActualApiContract, input: FirstBudgetInput): Promise<string> {
  if (!api.getPreferences || (await api.getPreferences()).defaultCurrencyCode !== input.currency) throw new Error();
  if ((await api.getAccounts()).length !== 0 || !api.q || !api.aqlQuery) throw new Error();
  const transactions = await api.aqlQuery(api.q('transactions').select(['id']).limit(1));
  if (!Array.isArray(transactions.data) || transactions.data.length !== 0) throw new Error();
  const categories = await api.getCategories();
  // Exact pinned bundled SDK 26.12 database retains these two income
  // categories and one income group after runImport removes expense groups.
  if (!Array.isArray(categories) || categories.length !== 2 ||
      categories.some(category => !category.id || !category.group_id || category.is_income !== true)) throw new Error();
  if (new Set(categories.map(category => category.id)).size !== 2 ||
      new Set(categories.map(category => category.group_id)).size !== 1 ||
      categories.map(category => category.name).sort().join('|') !== 'Income|Starting Balances') throw new Error();
  return JSON.stringify(categories.map(category => [category.id, category.name, category.group_id]).sort((a, b) => a[0]!.localeCompare(b[0]!)));
}

export async function createBudgetWithSdk(api: ActualApiContract, input: FirstBudgetInput): Promise<FirstBudgetIdentity> {
  if (!api.runImport || !api.setPreference || !api.getPreferences || !api.q || !api.aqlQuery) throw new ActualAdapterError('BUDGET_CREATION_UNAVAILABLE', 'The Actual client does not support verified budget creation.');
  await assertEmptyBudgetInventory(api);
  try {
    await api.runImport(input.name, async () => {
      await api.setPreference!('defaultCurrencyCode', input.currency);
    });
    // The pinned SDK intentionally swallows upload failures inside runImport.
    // Success requires exact positive remote inventory and independent download later.
    const identity = oneConfirmedBudget(await inventory(api), input.name);
    // Never initiate synchronization against an unconfirmed file or group.
    await api.sync();
    const synced = oneConfirmedBudget(await inventory(api), input.name);
    if (synced.cloudFileId !== identity.cloudFileId || synced.syncId !== identity.syncId) throw new Error();
    const categorySignature = await verifiedContents(api, input);
    return { ...input, ...identity, categorySignature };
  } catch {
    throw new ActualAdapterError('BUDGET_CREATION_UNCERTAIN', 'Budget creation may have changed Actual. Do not repeat the operation before verifying it.');
  }
}

export async function verifyDownloadedBudget(api: ActualApiContract, expected: FirstBudgetIdentity): Promise<void> {
  const identity = oneConfirmedBudget(await inventory(api), expected.name);
  if (identity.cloudFileId !== expected.cloudFileId || identity.syncId !== expected.syncId ||
      await verifiedContents(api, expected) !== expected.categorySignature) throw new Error();
}

/** Reconstruct the verified signature from the exact downloaded budget, never from a name alone. */
export async function inspectFirstDownload(api: ActualApiContract, expected: Omit<FirstBudgetIdentity, 'categorySignature'>) {
  const actual = oneConfirmedBudget(await inventory(api), expected.name);
  if (actual.cloudFileId !== expected.cloudFileId || actual.syncId !== expected.syncId) throw new Error();
  return verifiedContents(api, { name: expected.name, currency: expected.currency });
}

/** In an isolated cache, require one new identity and an unchanged authenticated
 * inventory for every previously existing file. Never infer upload from runImport. */
export async function createAdditionalBudget(api: ActualApiContract, input: FirstBudgetInput, previous: readonly ActualRemoteBudgetRecord[]) {
  const before = await inventory(api);
  const ordered = (rows: readonly ActualRemoteBudgetRecord[]) => JSON.stringify([...rows].sort((a,b) => a.fileId.localeCompare(b.fileId)).map(row => [row.fileId, row.groupId, row.name, row.deleted, row.encryptKeyId]));
  if (!previous.length || previous.length >= 998 || before.all.some(row => row.state !== 'remote') ||
      ordered(before.remote) !== ordered(previous) || previous.some(row => row.name.trim().toLowerCase() === input.name.toLowerCase())) throw new Error();
  await api.runImport!(input.name, async () => { await api.setPreference!('defaultCurrencyCode', input.currency); });
  async function inspect() {
    const { remote, all } = await inventory(api);
    const fresh = remote.filter(row => !previous.some(old => old.fileId === row.fileId));
    if (ordered(remote.filter(row => !fresh.includes(row))) !== ordered(previous) ||
        fresh.length !== 1 || previous.some(old => old.groupId === fresh[0]?.groupId)) throw new Error();
    return oneConfirmedBudget({ remote: fresh, all: all.filter(row => row.state !== 'remote' || row.cloudFileId === fresh[0]?.fileId) }, input.name);
  }
  const created = await inspect();
  await api.sync();
  const after = await inspect();
  if (created.cloudFileId !== after.cloudFileId || created.syncId !== after.syncId) throw new Error();
  return { ...input, ...created, categorySignature: await verifiedContents(api, input) };
}

export async function verifyAdditionalBudget(api: ActualApiContract, expected: FirstBudgetIdentity) {
  const { remote, all } = await inventory(api);
  const selected = oneConfirmedBudget({
    remote: remote.filter(row => row.fileId === expected.cloudFileId),
    all: all.filter(row => row.cloudFileId === expected.cloudFileId || row.groupId === expected.syncId),
  }, expected.name);
  if (selected.cloudFileId !== expected.cloudFileId || selected.syncId !== expected.syncId ||
      await verifiedContents(api, expected) !== expected.categorySignature) throw new Error();
}
