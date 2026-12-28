import { randomUUID } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { readAccountScope } from './account-scope.js';
import { readAppPreferences } from './app-preferences.js';
import { readCurrencyPreferences } from './currency-preferences.js';
import { readDocumentFile, readDocumentIndex } from './documents-store.js';
import { readFinancialActionState } from './financial-actions-store.js';
import { readFindingReviewState } from './intelligence-store.js';
import { readPeriodicReviewState } from './periodic-review-store.js';
import { readPlanningData } from './planning-store.js';
import { readWealthData } from './wealth-store.js';

const STATE_FILES = [
  'account-scope-preferences.json',
  'app-preferences.json',
  'currency-preferences.json',
  'financial-intelligence-state.json',
  'financial-actions.json',
  'periodic-reviews.json',
  'planning-data.json',
  'wealth-data.json',
  'documents-index.json',
] as const;
const PARTITION_MARKER = '.personal-budget-context.json';
const OWNER_MARKER = '.legacy-state-owner.json';
const DOCUMENT_NAME = /^[0-9a-f-]{36}\.(?:pdf|jpg|png)$/;

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) { if (isMissing(error)) return false; throw error; }
}
async function assertRegularFile(path: string, label: string, maxBytes: number): Promise<void> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) {
    throw new Error(label);
  }
}
async function validateState(directory: string): Promise<void> {
  await Promise.all([
    readAccountScope(directory),
    readAppPreferences(directory),
    readCurrencyPreferences(directory, 'EUR'),
    readFindingReviewState(directory),
    readFinancialActionState(directory),
    readPeriodicReviewState(directory),
    readPlanningData(directory),
    readWealthData(directory),
  ]);
  const index = await readDocumentIndex(directory);
  for (const document of index.documents) await readDocumentFile(directory, document);
}
async function copyLegacyJsonFiles(sourceDirectory: string, stagingDirectory: string): Promise<void> {
  for (const name of STATE_FILES) {
    const source = join(sourceDirectory, name);
    const info = await lstat(source).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
    if (!info) continue;
    if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024 * 1024) {
      throw new Error('Legacy application state contains an unsafe or oversized file.');
    }
    const value = JSON.parse(await readFile(source, 'utf8')) as unknown;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Legacy application state contains an invalid document.');
    }
    const target = join(stagingDirectory, name);
    await copyFile(source, target);
    await chmod(target, 0o600).catch(() => undefined);
  }
}
async function listLegacyDocumentNames(sourceDirectory: string): Promise<string[]> {
  const source = join(sourceDirectory, 'documents');
  const info = await lstat(source).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
  if (!info) return [];
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Legacy document storage is not a safe directory.');
  const names = await readdir(source);
  for (const name of names) {
    if (!DOCUMENT_NAME.test(name)) throw new Error('Legacy document storage contains an unexpected filename.');
    const file = await lstat(join(source, name));
    if (!file.isFile() || file.isSymbolicLink() || file.size < 8 || file.size > 10 * 1024 * 1024) {
      throw new Error('Legacy document storage contains an unsafe file.');
    }
  }
  return names;
}
async function validateLegacyDocumentIndex(sourceDirectory: string, names: readonly string[]): Promise<void> {
  if (names.length === 0) return;
  const indexPath = join(sourceDirectory, 'documents-index.json');
  if (!await exists(indexPath)) throw new Error('Legacy documents exist without a document index.');
  const parsed = JSON.parse(await readFile(indexPath, 'utf8')) as { documents?: unknown };
  if (!Array.isArray(parsed.documents)) throw new Error('Legacy document index is invalid.');
  const indexed = new Set<string>();
  for (const entry of parsed.documents) {
    if (entry === null || typeof entry !== 'object' || typeof (entry as { fileName?: unknown }).fileName !== 'string') {
      throw new Error('Legacy document index contains an invalid entry.');
    }
    indexed.add((entry as { fileName: string }).fileName);
  }
  if (indexed.size !== names.length || names.some((name) => !indexed.has(name))) {
    throw new Error('Legacy document inventory does not match its index.');
  }
}
async function copyLegacyDocuments(sourceDirectory: string, stagingDirectory: string): Promise<void> {
  const names = await listLegacyDocumentNames(sourceDirectory);
  await validateLegacyDocumentIndex(sourceDirectory, names);
  if (names.length === 0) return;
  const target = join(stagingDirectory, 'documents');
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const name of names) {
    const file = join(target, name);
    await copyFile(join(sourceDirectory, 'documents', name), file);
    await chmod(file, 0o600).catch(() => undefined);
  }
}
async function writePartitionMarker(directory: string, key: string): Promise<void> {
  const path = join(directory, PARTITION_MARKER);
  await writeFile(path, JSON.stringify({ version: 1, budgetKey: key }) + '\n', { flag: 'wx', mode: 0o600 });
  await chmod(path, 0o600).catch(() => undefined);
}
async function validatePartitionMarker(path: string, expectedKey: string): Promise<void> {
  await assertRegularFile(path, 'Budget state identity marker is unsafe.', 4_096);
  const marker = JSON.parse(await readFile(path, 'utf8')) as { version?: unknown; budgetKey?: unknown };
  if (marker.version !== 1 || marker.budgetKey !== expectedKey) {
    throw new Error('Budget state identity marker is inconsistent.');
  }
}
async function installLegacyPartition(
  sourceDirectory: string,
  targetDirectory: string,
  key: string,
  copyLegacy: boolean,
): Promise<void> {
  const stage = join(resolve(targetDirectory, '..'), '.budget-state-stage-' + randomUUID());
  await mkdir(stage, { recursive: false, mode: 0o700 });
  try {
    if (copyLegacy) {
      await copyLegacyJsonFiles(sourceDirectory, stage);
      await copyLegacyDocuments(sourceDirectory, stage);
    }
    await validateState(stage);
    await writePartitionMarker(stage, key);
    if (await exists(targetDirectory)) throw new Error('The target budget state already exists; migration will not overwrite it.');
    await rename(stage, targetDirectory);
    await chmod(targetDirectory, 0o700).catch(() => undefined);
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
async function hasLegacyState(directory: string): Promise<boolean> {
  for (const name of STATE_FILES) {
    if (await exists(join(directory, name))) return true;
  }
  const documents = join(directory, 'documents');
  if (!await exists(documents)) return false;
  const info = await lstat(documents);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Legacy document storage is not a safe directory.');
  return (await readdir(documents)).length > 0;
}
async function readLegacyOwnerKey(path: string): Promise<string> {
  await assertRegularFile(path, 'Legacy state ownership marker is unsafe.', 4_096);
  const marker = JSON.parse(await readFile(path, 'utf8')) as { version?: unknown; budgetKey?: unknown };
  if (marker.version !== 1 || typeof marker.budgetKey !== 'string' || !/^[a-f0-9]{64}$/.test(marker.budgetKey)) {
    throw new Error('Legacy state ownership marker is invalid.');
  }
  return marker.budgetKey;
}
async function claimLegacyOwner(
  stateRoot: string,
  legacyDirectory: string,
  key: string,
): Promise<{ readonly ownerKey: string | null; readonly created: boolean }> {
  const path = join(stateRoot, OWNER_MARKER);
  if (await exists(path)) return { ownerKey: await readLegacyOwnerKey(path), created: false };
  if (!await hasLegacyState(legacyDirectory)) return { ownerKey: null, created: false };
  try {
    await writeFile(path, JSON.stringify({ version: 1, budgetKey: key }) + '\n', { flag: 'wx', mode: 0o600 });
    await chmod(path, 0o600).catch(() => undefined);
    return { ownerKey: key, created: true };
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    return { ownerKey: await readLegacyOwnerKey(path), created: false };
  }
}
async function prepareExistingPartition(target: string, key: string): Promise<boolean> {
  if (!await exists(target)) return false;
  const info = await lstat(target);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Budget state partition is not a safe directory.');
  const marker = join(target, PARTITION_MARKER);
  if (await exists(marker)) {
    await validatePartitionMarker(marker, key);
    return true;
  }
  if ((await readdir(target)).length > 0) {
    throw new Error('Budget state partition exists without an identity marker; refusing to adopt it.');
  }
  await rm(target, { recursive: true, force: true });
  return false;
}

export async function ensureBudgetStatePartition(
  stateDirectory: string,
  legacyDirectory: string,
  key: string,
): Promise<string> {
  const stateRoot = resolve(stateDirectory);
  const budgetsRoot = join(stateRoot, 'budgets');
  await mkdir(budgetsRoot, { recursive: true, mode: 0o700 });
  const rootInfo = await lstat(budgetsRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error('Budget state partition root is not a safe directory.');
  }
  const target = join(budgetsRoot, key);
  if (await prepareExistingPartition(target, key)) return target;
  const owner = await claimLegacyOwner(stateRoot, legacyDirectory, key);
  if (owner.ownerKey && owner.ownerKey !== key) {
    const ownerPartition = join(budgetsRoot, owner.ownerKey);
    if (!await exists(ownerPartition)) {
      throw new Error('Legacy state owner marker references a missing budget partition; refusing cross-budget adoption.');
    }
    await validatePartitionMarker(join(ownerPartition, PARTITION_MARKER), owner.ownerKey);
  }
  try {
    await installLegacyPartition(legacyDirectory, target, key, owner.ownerKey === key);
  } catch (error) {
    if (owner.created && !await exists(target)) {
      const ownerPath = join(stateRoot, OWNER_MARKER);
      const currentOwner = await readLegacyOwnerKey(ownerPath).catch(() => null);
      if (currentOwner === key) await rm(ownerPath, { force: true }).catch(() => undefined);
    }
    throw error;
  }
  return target;
}

/** Prepare an empty partition for a newly created budget, never adopting legacy files. */
export async function ensureFreshBudgetStatePartition(stateDirectory: string, legacyDirectory: string, key: string): Promise<void> {
  if (!/^[a-f0-9]{64}$/u.test(key)) throw new Error('Invalid new budget state key.');
  const stateRoot = resolve(stateDirectory);
  if (await hasLegacyState(legacyDirectory) || await exists(join(stateRoot, OWNER_MARKER))) {
    throw new Error('Existing application state must not be assigned to a new budget.');
  }
  const budgetsRoot = join(stateRoot, 'budgets');
  await mkdir(budgetsRoot, { recursive: true, mode: 0o700 });
  const info = await lstat(budgetsRoot);
  if (!info.isDirectory() || info.isSymbolicLink() || (await readdir(budgetsRoot)).length) throw new Error('Existing budget partitions must be preserved.');
  await installLegacyPartition(legacyDirectory, join(budgetsRoot, key), key, false);
}

/** Read-only witness for a previously verified attachment. Never create,
 * migrate or adopt another partition while reopening it. */
export async function assertAttachedBudgetStatePartition(stateDirectory: string, key: string): Promise<void> {
  const root = join(resolve(stateDirectory), 'budgets');
  const target = join(root, key);
  for (const path of [root, target]) {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path) throw new Error('Attached budget partition is not a safe directory.');
  }
  await validatePartitionMarker(join(target, PARTITION_MARKER), key);
}

/** Restoration startup is fenced: never repair, adopt or migrate archived PB state. */
export async function assertExistingRestoredBudgetPartition(stateDirectory:string,key:string):Promise<void>{
  if(!/^[a-f0-9]{64}$/u.test(key))throw new Error('Restored budget partition unavailable.');
  const root=resolve(stateDirectory),budgets=join(root,'budgets'),target=join(budgets,key);
  for(const path of [root,budgets,target]){
    const info=await lstat(path);
    if(!info.isDirectory()||info.isSymbolicLink()||await realpath(path)!==path)throw new Error('Restored budget partition unavailable.');
  }
  const marker=join(target,PARTITION_MARKER);
  await assertRegularFile(marker,'Restored budget partition unavailable.',4_096);
  if(await realpath(marker)!==marker||await readFile(marker,'utf8')!==JSON.stringify({version:1,budgetKey:key})+'\n')throw new Error('Restored budget partition unavailable.');
}

/** A second, empty ledger must never adopt the previous ledger's files. */
export async function installAdditionalPartition(state: string, key: string) {
  if (!/^[a-f0-9]{64}$/u.test(key)) throw new Error();
  const root = join(resolve(state), 'budgets');
  const target = join(root, key);
  if (await realpath(root) !== root || await exists(target)) throw new Error();
  await installLegacyPartition(root, target, key, false);
}
