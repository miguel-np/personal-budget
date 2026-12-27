import { chmod, copyFile, lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  APP_STATE_FILE_NAMES,
  MAX_STATE_FILE_BYTES,
  type BackupManifest,
  type BackupManifestDocumentFile,
  type BackupManifestFile,
  validateBackupManifest,
  validateStatementInbox,
} from './backup-restore.js';
import { listDocumentFilesForBackup, readDocumentFile, readDocumentIndex } from '../services/api/src/documents-store.js';

export interface StateBundleDependencies {
  readonly appDataDir: string;
  readonly legacyDataDir: string;
  readonly appStateRoot: string;
  readonly assertDirectory: (path: string, message: string) => Promise<void>;
  readonly checksumFile: (path: string) => Promise<string>;
  readonly isMissing: (error: unknown) => boolean;
}

interface StateDirectoryInventory {
  readonly files: readonly BackupManifestFile[];
  readonly documents: readonly BackupManifestDocumentFile[];
}

export async function buildBudgetStateSnapshot(
  appSnapshot: string,
  dependencies: StateBundleDependencies,
): Promise<BackupManifest['personalBudgetState']> {
  const { appDataDir, legacyDataDir, appStateRoot, assertDirectory, checksumFile, isMissing } = dependencies;
  const legacySnapshot = join(appSnapshot, 'legacy');
  const budgetsSnapshot = join(appSnapshot, 'budgets');

  await mkdir(appSnapshot, { recursive: true, mode: 0o700 });
  await mkdir(legacyDataDir, { recursive: true, mode: 0o700 });
  await assertDirectory(legacyDataDir, 'Legacy Actual SDK cache directory is unsafe.');
  await mkdir(appDataDir, { recursive: true, mode: 0o700 });
  await assertDirectory(appDataDir, 'Personal Budget application state directory is unsafe.');

  async function hashStateFile(path: string, name: typeof APP_STATE_FILE_NAMES[number]): Promise<BackupManifestFile> {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('App-owned state must be a regular file: ' + name);
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('App-owned state is not a JSON object: ' + name);
    }
    if (name === 'statement-inbox.json') validateStatementInbox(parsed);
    return { name, sizeBytes: info.size, sha256: await checksumFile(path) };
  }

  async function copyOwnedStateDirectory(sourceDirectory: string, targetDirectory: string, budget: boolean): Promise<StateDirectoryInventory> {
    await assertDirectory(sourceDirectory, 'Personal Budget state partition is missing or unsafe.');
    await mkdir(targetDirectory, { recursive: true, mode: 0o700 });
    const files: BackupManifestFile[] = [];
    for (const name of APP_STATE_FILE_NAMES) {
      if (!budget && name === 'statement-inbox.json') continue;
      const source = join(sourceDirectory, name);
      const info = await lstat(source).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
      if (!info) continue;
      if (!info.isFile() || info.isSymbolicLink() ||
          (name === 'statement-inbox.json' && info.size > MAX_STATE_FILE_BYTES)) {
        throw new Error('Refusing to back up non-regular or oversized application state: ' + name);
      }
      const entry = await hashStateFile(source, name);
      await copyFile(source, join(targetDirectory, name));
      await chmod(join(targetDirectory, name), 0o600).catch(() => undefined);
      files.push(entry);
    }

    const documents = await listDocumentFilesForBackup(sourceDirectory);
    const documentsSnapshot = join(targetDirectory, 'documents');
    await mkdir(documentsSnapshot, { recursive: true, mode: 0o700 });
    for (const file of documents) {
      await copyFile(join(sourceDirectory, 'documents', file.fileName), join(documentsSnapshot, file.fileName));
      await chmod(join(documentsSnapshot, file.fileName), 0o600).catch(() => undefined);
    }
    return { files, documents };
  }

  async function readLegacyOwnerBudgetKey(): Promise<string | null> {
    const markerPath = join(appDataDir, '.legacy-state-owner.json');
    const info = await lstat(markerPath).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
    if (!info) return null;
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4_096) {
      throw new Error('Legacy state ownership marker is unsafe.');
    }
    const marker = JSON.parse(await readFile(markerPath, 'utf8')) as { version?: unknown; budgetKey?: unknown };
    if (marker.version !== 1 || typeof marker.budgetKey !== 'string' || !/^[a-f0-9]{64}$/.test(marker.budgetKey)) {
      throw new Error('Legacy state ownership marker is invalid.');
    }
    return marker.budgetKey;
  }

  const legacyInventory = await copyOwnedStateDirectory(legacyDataDir, legacySnapshot, false);
  await mkdir(budgetsSnapshot, { recursive: true, mode: 0o700 });
  const sourceBudgets = join(appDataDir, 'budgets');
  await mkdir(sourceBudgets, { recursive: true, mode: 0o700 });
  await assertDirectory(sourceBudgets, 'Personal Budget budget partition directory is unsafe.');
  const budgetNames = await readdir(sourceBudgets);
  const partitions: NonNullable<BackupManifest['personalBudgetState']['budgets']>[number][] = [];

  for (const key of budgetNames.sort()) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Budget state contains an unexpected partition name.');
    const source = join(sourceBudgets, key);
    await assertDirectory(source, 'Budget state partition is not a regular directory.');
    const markerPath = join(source, '.personal-budget-context.json');
    const markerInfo = await lstat(markerPath).catch(() => null);
    if (!markerInfo?.isFile() || markerInfo.isSymbolicLink() || markerInfo.size > 4_096) {
      throw new Error('Budget state partition has no safe identity marker.');
    }
    const marker = JSON.parse(await readFile(markerPath, 'utf8')) as { version?: unknown; budgetKey?: unknown };
    if (marker.version !== 1 || marker.budgetKey !== key) throw new Error('Budget state partition identity marker does not match its directory.');

    const allowed = new Set([...APP_STATE_FILE_NAMES, 'documents', '.personal-budget-context.json']);
    const sourceEntries = await readdir(source);
    if (sourceEntries.some((name) => !allowed.has(name))) {
      throw new Error('Budget state partition contains an unowned file; refusing to omit it from backup.');
    }
    const target = join(budgetsSnapshot, key);
    const inventory = await copyOwnedStateDirectory(source, target, true);
    await copyFile(markerPath, join(target, '.personal-budget-context.json'));
    await chmod(join(target, '.personal-budget-context.json'), 0o600).catch(() => undefined);
    partitions.push({
      key,
      directory: 'budgets/' + key,
      files: inventory.files,
      documents: { directory: 'documents', files: inventory.documents },
    });
  }

  const ownerKey = await readLegacyOwnerBudgetKey();
  const result: BackupManifest['personalBudgetState'] = {
    root: appStateRoot as 'personal-budget-state',
    legacy: {
      directory: 'legacy',
      files: legacyInventory.files,
      documents: { directory: 'documents', files: legacyInventory.documents },
    },
    budgets: partitions,
    legacyOwnerBudgetKey: ownerKey,
  };
  return result;
}

interface SnapshotValidationDependencies {
  readonly assertDirectory: (path: string, message: string) => Promise<void>;
  readonly checksumFile: (path: string) => Promise<string>;
}

async function validateStateFiles(
  directory: string,
  files: readonly BackupManifestFile[],
  checksumFile: (path: string) => Promise<string>,
): Promise<void> {
  for (const file of files) {
    const path = join(directory, file.name);
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== file.sizeBytes ||
        await checksumFile(path) !== file.sha256) {
      throw new Error('Backup Personal Budget state failed semantic integrity validation: ' + file.name);
    }
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Backup state JSON is invalid: ' + file.name);
    }
    if (file.name === 'statement-inbox.json') validateStatementInbox(parsed);
  }
}

async function validatePartitionMarker(directory: string, budgetKey: string): Promise<void> {
  const markerPath = join(directory, '.personal-budget-context.json');
  const markerInfo = await lstat(markerPath);
  if (!markerInfo.isFile() || markerInfo.isSymbolicLink() || markerInfo.size > 4_096) {
    throw new Error('Backup partition identity marker is unsafe.');
  }
  const marker = JSON.parse(await readFile(markerPath, 'utf8')) as { version?: unknown; budgetKey?: unknown };
  if (marker.version !== 1 || marker.budgetKey !== budgetKey) {
    throw new Error('Backup partition identity marker does not match its manifest.');
  }
}

async function validateDocumentInventory(
  directory: string,
  documents: { readonly directory: 'documents'; readonly files: readonly BackupManifestDocumentFile[] },
  dependencies: SnapshotValidationDependencies,
): Promise<void> {
  const documentsDirectory = join(directory, 'documents');
  await dependencies.assertDirectory(documentsDirectory, 'Backup local document directory is missing or unsafe.');
  const index = await readDocumentIndex(directory);
  if (index.documents.length !== documents.files.length) throw new Error('Backup document index count does not match its manifest.');
  const expectedNames = new Set(documents.files.map((file) => file.fileName));
  const actualNames = await readdir(documentsDirectory);
  if (actualNames.length !== expectedNames.size || actualNames.some((name) => !expectedNames.has(name))) {
    throw new Error('Backup binary document inventory does not match its manifest.');
  }
  const manifestByName = new Map(documents.files.map((file) => [file.fileName, file]));
  for (const record of index.documents) {
    const file = manifestByName.get(record.fileName);
    if (!file || file.sizeBytes !== record.sizeBytes || file.sha256 !== record.sha256) {
      throw new Error('Backup document metadata does not match the binary manifest.');
    }
    const content = await readDocumentFile(directory, record);
    const digest = await dependencies.checksumFile(join(documentsDirectory, record.fileName));
    if (content.length !== file.sizeBytes || digest !== file.sha256) {
      throw new Error('Backup document failed semantic integrity validation.');
    }
  }
}

async function validateStateDirectory(
  directory: string,
  files: readonly BackupManifestFile[],
  documents: { readonly directory: 'documents'; readonly files: readonly BackupManifestDocumentFile[] } | undefined,
  budgetKey: string | undefined,
  dependencies: SnapshotValidationDependencies,
): Promise<void> {
  await dependencies.assertDirectory(directory, 'Backup Personal Budget state directory is missing or unsafe.');
  const expectedFiles = new Set(files.map((file) => file.name));
  const actualEntries = await readdir(directory);
  const expectedEntries = new Set([
    ...expectedFiles,
    ...(documents ? ['documents'] : []),
    ...(budgetKey ? ['.personal-budget-context.json'] : []),
  ]);
  if (actualEntries.length !== expectedEntries.size || actualEntries.some((name) => !expectedEntries.has(name))) {
    throw new Error('Backup Personal Budget state inventory does not match its manifest.');
  }
  await validateStateFiles(directory, files, dependencies.checksumFile);
  if (budgetKey) await validatePartitionMarker(directory, budgetKey);
  if (documents) await validateDocumentInventory(directory, documents, dependencies);
}

async function validatePartitionedState(
  legacyDirectory: string,
  budgetsDirectory: string,
  manifest: BackupManifest,
  dependencies: SnapshotValidationDependencies,
): Promise<void> {
  const legacy = manifest.personalBudgetState.legacy!;
  await validateStateDirectory(legacyDirectory, legacy.files, legacy.documents, undefined, dependencies);
  const partitions = manifest.personalBudgetState.budgets ?? [];
  const expectedBudgetKeys = new Set(partitions.map((partition) => partition.key));
  await dependencies.assertDirectory(budgetsDirectory, 'Backup budget partition directory is missing or unsafe.');
  const actualBudgetKeys = await readdir(budgetsDirectory);
  if (actualBudgetKeys.length !== expectedBudgetKeys.size ||
      actualBudgetKeys.some((key) => !expectedBudgetKeys.has(key))) {
    throw new Error('Backup partition inventory does not match its manifest.');
  }
  for (const partition of partitions) {
    await validateStateDirectory(
      join(budgetsDirectory, partition.key),
      partition.files,
      partition.documents,
      partition.key,
      dependencies,
    );
  }
}

export async function validateBudgetStateSnapshot(
  stateDirectory: string,
  manifest: BackupManifest,
  dependencies: SnapshotValidationDependencies,
): Promise<void> {
  validateBackupManifest(manifest);
  await dependencies.assertDirectory(stateDirectory, 'Backup Personal Budget state directory is missing or unsafe.');
  if (manifest.schemaVersion === 1 || manifest.schemaVersion === 2) {
    const files = manifest.personalBudgetState.files ?? [];
    const documents = manifest.schemaVersion === 2 ? manifest.personalBudgetState.documents : undefined;
    await validateStateDirectory(stateDirectory, files, documents, undefined, dependencies);
    return;
  }
  if ((await readdir(stateDirectory)).sort().join('|') !== 'budgets|legacy') {
    throw new Error('Backup partition root inventory does not match its manifest.');
  }
  await validatePartitionedState(join(stateDirectory, 'legacy'), join(stateDirectory, 'budgets'), manifest, dependencies);
}

export async function verifyInstalledBudgetState(
  source: string, appState: string, legacy: string, manifest: BackupManifest, dependencies: SnapshotValidationDependencies,
): Promise<void> {
  const state = manifest.personalBudgetState;
  const budgets = await Promise.all((state.budgets ?? []).map(async partition => ({
    ...partition,
    files: await Promise.all(partition.files.map(async file => {
      if (file.name !== 'statement-inbox.json') return file;
      // The authenticated source undergoes the inbox review migration before
      // install. Compare the installed bytes with that exact migrated state.
      const path = join(source, partition.directory, file.name);
      return { ...file, sizeBytes: (await lstat(path)).size, sha256: await dependencies.checksumFile(path) };
    })),
  })));
  await validatePartitionedState(legacy, join(appState, 'budgets'), { ...manifest, personalBudgetState: { ...state, budgets } }, dependencies);
  const owner = await readFile(join(appState, '.legacy-state-owner.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const expected = state.legacyOwnerBudgetKey ? JSON.stringify({ version: 1, budgetKey: state.legacyOwnerBudgetKey }) + '\n' : null;
  if (owner !== expected) throw new Error('Installed legacy state owner differs from the restored archive.');
}
