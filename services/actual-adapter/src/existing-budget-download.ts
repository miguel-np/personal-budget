import type { Dirent } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { normalizeCurrencyCode } from '@personal-budget/finance-core';
import type { ActualAdapterConfig, ActualApiContract, ActualBudgetFileRecord } from './actual-api-contract.js';
import { ActualAdapterError } from './actual-adapter-error.js';

const Name = z.string().min(1).max(100).refine(value => value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value));
const Identity = z.object({ cloudFileId: z.uuid(), syncId: z.uuid(), name: Name }).strict();
export type ExistingBudgetIdentity = z.infer<typeof Identity>;
export interface ExistingBudgetCandidate extends ExistingBudgetIdentity { readonly encrypted: boolean }
export interface ExistingBudgetLocalIdentity extends ExistingBudgetIdentity { readonly localId: string }
export interface ExistingBudgetDownload extends ExistingBudgetLocalIdentity { readonly currency: string | null }
const Remote = z.array(z.object({
  fileId: z.uuid(), groupId: z.uuid(), name: Name, deleted: z.boolean(),
  encryptKeyId: z.string().min(1).max(128).nullable(),
})).max(1000);

export async function listLocalBudgetRecords(api: ActualApiContract): Promise<readonly { readonly cloudFileId: string; readonly syncId: string; readonly name: string }[]> {
  if (!api.getBudgets) throw new ActualAdapterError('UPSTREAM_FAILURE', 'The configured Actual API client cannot enumerate local budgets.');
  const budgets = await api.getBudgets();
  return budgets
    .filter((budget) =>
      budget.state !== 'remote' &&
      typeof budget.id === 'string' && budget.id.trim().length > 0 &&
      typeof budget.groupId === 'string' && budget.groupId.trim().length > 0 &&
      typeof budget.cloudFileId === 'string' && budget.cloudFileId.trim().length > 0,
    )
    .map((budget) => ({ cloudFileId: budget.cloudFileId!.trim(), syncId: budget.groupId!.trim(), name: budget.name.trim().slice(0, 120) }))
    .filter((budget) => budget.name.length > 0);
}

function unavailable() {
  return new ActualAdapterError('UPSTREAM_FAILURE', 'The existing budget inventory could not be verified.');
}
export function assertExistingBudgetSession(config: ActualAdapterConfig, api: ActualApiContract, selectedSyncId?: string): void {
  if ((selectedSyncId === undefined ? Boolean(config.budgetId) : config.budgetId !== selectedSyncId) ||
      config.serverURL !== 'http://127.0.0.1:5006' || !config.password || !api.shutdownWithoutBudgetSync) throw unavailable();
}
function matches(row: ActualBudgetFileRecord, identity: ExistingBudgetIdentity): boolean {
  return row.cloudFileId === identity.cloudFileId && row.groupId === identity.syncId && row.name === identity.name;
}
function sameIdentity(left: ExistingBudgetIdentity, right: ExistingBudgetIdentity): boolean {
  return left.cloudFileId === right.cloudFileId && left.syncId === right.syncId && left.name === right.name;
}
async function assertPrivateCache(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(directory) !== resolve(directory) ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) throw unavailable();
}
export async function assertPristineDownloadCache(directory: string): Promise<void> {
  await assertPrivateCache(directory);
  if ((await readdir(directory)).length !== 0) throw unavailable();
}
/** The canonical SDK root must still contain only the exact independently
 * verified local ID. Reject extra/staged entries even if SDK listing omits them. */
export async function assertVerifiedLocalCache(directory: string, localId: string): Promise<void> {
  if (!z.uuid().safeParse(localId).success) throw unavailable();
  await assertSingleBudgetDirectory(directory, localId);
}

/** Check the physical cache after the caller validates the SDK-specific ID. */
export async function assertSingleBudgetDirectory(directory: string, localId: string): Promise<void> {
  if (!/^[a-zA-Z0-9-]{1,128}$/u.test(localId)) throw unavailable();
  await assertPrivateCache(directory);
  const names = await readdir(directory);
  if (names.length !== 1 || names[0] !== localId) throw unavailable();
  const budgetDir = join(directory, localId);
  const info = await lstat(budgetDir);
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(budgetDir) !== budgetDir ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o022) !== 0))) throw unavailable();
  const entries = await readdir(budgetDir, { withFileTypes: true });
  for (const required of ['metadata.json', 'db.sqlite']) {
    if (!entries.some(entry => entry.name === required && entry.isFile())) throw unavailable();
  }
  for (const entry of entries) await assertSafeBudgetEntry(budgetDir, entry);
}
async function assertSafeRegularEntry(directory: string, entry: Dirent): Promise<void> {
  const item = await lstat(join(directory, entry.name));
  if (!entry.isFile() || !item.isFile() || item.isSymbolicLink() || item.nlink !== 1 ||
      (process.getuid && (item.uid !== process.getuid() || (item.mode & 0o022) !== 0))) throw unavailable();
}
async function assertSafeBudgetEntry(directory: string, entry: Dirent): Promise<void> {
  if (entry.name === 'backups' && entry.isDirectory()) {
    // The pinned SDK can maintain its own timestamped local cache archives.
    // Inspect names and file types only; never open or restore their contents.
    const path = join(directory, entry.name), info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path ||
        (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o022) !== 0))) throw unavailable();
    const entries = await readdir(path, { withFileTypes: true });
    if (entries.length > 100) throw unavailable();
    for (const child of entries) {
      if (!/^(?:\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.zip|db\.\d+\.sqlite\.tmp)$/u.test(child.name)) throw unavailable();
      await assertSafeRegularEntry(path, child);
    }
    return;
  }
  if (!/^(?:metadata\.json|(?:db|cache)\.sqlite(?:-wal|-shm|-journal)?)$/u.test(entry.name)) throw unavailable();
  await assertSafeRegularEntry(directory, entry);
}

async function verifiedInventory(api: ActualApiContract): Promise<{
  readonly remote: readonly ExistingBudgetCandidate[];
  readonly local: readonly ActualBudgetFileRecord[];
}> {
  if (!api.verifySingleUserServer || !api.getRemoteBudgets || !api.getBudgets) throw unavailable();
  try {
    await api.verifySingleUserServer();
    // SDK getBudgets alone hides remote lookup failures; validate its remote
    // echo against the authenticated positive listing after that call.
    const all = await api.getBudgets();
    if (!Array.isArray(all) || all.length > 2000) throw unavailable();
    const rows = Remote.parse(await api.getRemoteBudgets());
    if (new Set(rows.map(row => row.fileId)).size !== rows.length ||
        new Set(rows.map(row => row.groupId)).size !== rows.length) throw unavailable();
    const remote = rows.filter(row => !row.deleted).map(row => ({
      cloudFileId: row.fileId, syncId: row.groupId, name: row.name, encrypted: row.encryptKeyId !== null,
    }));
    const echoes = all.filter(row => row.state === 'remote');
    if (echoes.length !== remote.length || remote.some(candidate =>
      echoes.filter(row => row.id === undefined && matches(row, candidate) &&
        (candidate.encrypted ? typeof row.encryptKeyId === 'string' && row.encryptKeyId.length > 0 : row.encryptKeyId === null)).length !== 1)) throw unavailable();
    return { remote, local: all.filter(row => row.state !== 'remote') };
  } catch {
    throw unavailable();
  }
}

export async function inspectExistingBudgets(api: ActualApiContract): Promise<readonly ExistingBudgetCandidate[]> {
  const { remote, local } = await verifiedInventory(api);
  // This initial connection path only supports an empty local cache. In
  // particular, a same-file stale local sync group must never be replaced.
  if (local.length) throw unavailable();
  return remote;
}

export async function verifyExistingLocalCandidate(api: ActualApiContract, directory: string, identity: ExistingBudgetIdentity): Promise<ExistingBudgetLocalIdentity> {
  const { remote, local } = await verifiedInventory(api);
  const localRow = local[0];
  if (!localRow || local.length !== 1 || localRow.state !== undefined || localRow.encryptKeyId != null ||
      !matches(localRow, identity) || !z.uuid().safeParse(localRow.id).success ||
      remote.filter(row => !row.encrypted && sameIdentity(row, identity)).length !== 1) throw unavailable();
  await assertVerifiedLocalCache(directory, localRow.id!);
  return { ...identity, localId: localRow.id! };
}

async function readNativeCurrency(api: ActualApiContract): Promise<string | null> {
  if (!api.getPreferences) throw unavailable();
  const preferences = await api.getPreferences();
  if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) throw unavailable();
  const value = preferences.defaultCurrencyCode;
  // Old budgets may never have set this preference. Keep that observation
  // unknown rather than substituting Personal Budget's currency or writing one.
  if (value === undefined || value === null) return null;
  if (normalizeCurrencyCode(value) !== value) throw unavailable();
  return value;
}
export async function readVerifiedDownload(api: ActualApiContract, directory: string, identity: ExistingBudgetIdentity): Promise<ExistingBudgetDownload> {
  const before = await verifyExistingLocalCandidate(api, directory, identity);
  const currency = await readNativeCurrency(api);
  // Loading must be confirmed by actual ledger reads, not merely metadata.
  const [accounts, categories] = await Promise.all([api.getAccounts(), api.getCategories()]);
  if (!Array.isArray(accounts) || !Array.isArray(categories) || await readNativeCurrency(api) !== currency) throw unavailable();
  const after = await verifyExistingLocalCandidate(api, directory, identity);
  if (after.localId !== before.localId) throw unavailable();
  return { ...after, currency };
}

/** Opening a verified cache uses the pinned SDK's exact local ID, never its
 * group-based download fallback. Verify before load on this authenticated
 * session, and before any explicit synchronization. */
export async function openVerifiedLocalBudget(api: ActualApiContract, directory: string, expected: ExistingBudgetDownload): Promise<ExistingBudgetDownload> {
  if (!api.loadBudget) throw unavailable();
  await assertVerifiedLocalCache(directory, expected.localId);
  const local = await verifyExistingLocalCandidate(api, directory, expected);
  if (local.localId !== expected.localId) throw unavailable();
  await api.loadBudget(expected.localId);
  const loaded = await readVerifiedDownload(api, directory, expected);
  if (loaded.localId !== expected.localId || loaded.currency !== expected.currency) throw unavailable();
  await api.sync();
  const synced = await readVerifiedDownload(api, directory, expected);
  if (synced.localId !== expected.localId || synced.currency !== expected.currency) throw unavailable();
  return synced;
}

/** The public pinned SDK searches local sync IDs before downloading. Only
 * invoke it in an empty, private, unselected cache; never pass a replacement
 * ID or an encryption password. Result is provisional until safely closed. */
export async function downloadExistingBudget(api: ActualApiContract, directory: string, input: ExistingBudgetIdentity): Promise<ExistingBudgetDownload> {
  const identity = Identity.parse(input);
  try {
    await assertPristineDownloadCache(directory);
    const candidates = await inspectExistingBudgets(api);
    if (candidates.filter(row => !row.encrypted && sameIdentity(row, identity)).length !== 1) throw unavailable();
    // Recheck the disk after potentially slow verified inventory reads.
    await assertPristineDownloadCache(directory);
    await api.downloadBudget(identity.syncId);
    return await readVerifiedDownload(api, directory, identity);
  } catch {
    throw unavailable();
  }
}
