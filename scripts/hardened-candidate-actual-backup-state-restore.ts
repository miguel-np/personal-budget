import { randomUUID } from 'node:crypto';
import { chmod, copyFile, cp, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { migrateStatementInboxForRestore, type BackupManifest, type BackupManifestDocumentFile, type BackupManifestFile } from './hardened-candidate-backup-restore.js';

export interface StateRestoreDependencies {
  readonly appDataDir: string;
  readonly legacyDataDir: string;
  readonly appStateRoot: string;
  readonly assertDirectory: (path: string, message: string) => Promise<void>;
  readonly isMissing: (error: unknown) => boolean;
}
export interface ExtractedBudgetBundle {
  readonly stage: string;
  readonly bundle: string;
  readonly manifest: BackupManifest;
}
interface FlatStateSnapshot {
  readonly files: ReadonlySet<string>;
  readonly documentsPresent: boolean;
}
interface AppStateSnapshot {
  readonly legacy: FlatStateSnapshot;
  readonly budgetsPresent: boolean;
  readonly legacyOwnerPresent: boolean;
}

export function createAppStateRestoreService(dependencies: StateRestoreDependencies) {
  const { appDataDir, legacyDataDir, appStateRoot, assertDirectory, isMissing } = dependencies;
  const files = [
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

  async function snapshotFlatState(sourceDirectory: string, safetyDirectory: string): Promise<FlatStateSnapshot> {
    await mkdir(safetyDirectory, { recursive: true, mode: 0o700 });
    const present = new Set<string>();
    for (const name of files) {
      const source = join(sourceDirectory, name);
      const info = await lstat(source).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
      if (!info) continue;
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('Current application state is not a regular file: ' + name);
      await copyFile(source, join(safetyDirectory, name));
      present.add(name);
    }
    const documentsSource = join(sourceDirectory, 'documents');
    const documentsInfo = await lstat(documentsSource).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
    if (documentsInfo) {
      if (!documentsInfo.isDirectory() || documentsInfo.isSymbolicLink()) throw new Error('Current local document storage is not a safe directory.');
      await cp(documentsSource, join(safetyDirectory, 'documents'), { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    }
    return { files: present, documentsPresent: Boolean(documentsInfo) };
  }

  async function snapshotAppState(safetyDirectory: string): Promise<AppStateSnapshot> {
    await mkdir(safetyDirectory, { recursive: true, mode: 0o700 });
    const legacy = await snapshotFlatState(legacyDataDir, join(safetyDirectory, 'legacy'));
    const budgetsPath = join(appDataDir, 'budgets');
    const budgetsInfo = await lstat(budgetsPath).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
    if (budgetsInfo) {
      if (!budgetsInfo.isDirectory() || budgetsInfo.isSymbolicLink()) throw new Error('Current budget partition storage is not a safe directory.');
      await cp(budgetsPath, join(safetyDirectory, 'budgets'), { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    }
    const ownerPath = join(appDataDir, '.legacy-state-owner.json');
    const ownerInfo = await lstat(ownerPath).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
    if (ownerInfo) {
      if (!ownerInfo.isFile() || ownerInfo.isSymbolicLink() || ownerInfo.size > 4_096) throw new Error('Current legacy state ownership marker is unsafe.');
      await copyFile(ownerPath, join(safetyDirectory, '.legacy-state-owner.json'));
    }
    return { legacy, budgetsPresent: Boolean(budgetsInfo), legacyOwnerPresent: Boolean(ownerInfo) };
  }

  async function installFlatState(
    sourceDirectory: string,
    targetDirectory: string,
    stateFiles: readonly BackupManifestFile[],
    documents: { readonly directory: 'documents'; readonly files: readonly BackupManifestDocumentFile[] } | undefined,
    preserveUnlistedV1Files = false,
  ): Promise<void> {
    await mkdir(targetDirectory, { recursive: true, mode: 0o700 });
    const included = new Set(stateFiles.map((file) => file.name));
    for (const name of files) {
      const target = join(targetDirectory, name);
      if (!included.has(name)) {
        if (preserveUnlistedV1Files && (name === 'wealth-data.json' || name === 'documents-index.json')) continue;
        await rm(target, { force: true });
        continue;
      }
      const temporary = target + '.' + randomUUID() + '.restore.tmp';
      try {
        await copyFile(join(sourceDirectory, name), temporary);
        await chmod(temporary, 0o600).catch(() => undefined);
        await rename(temporary, target);
        await chmod(target, 0o600).catch(() => undefined);
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
    }
    if (!documents) return;

    const source = join(sourceDirectory, 'documents');
    await assertDirectory(source, 'Backup local document directory is missing or unsafe.');
    const target = join(targetDirectory, 'documents');
    const temporary = target + '.' + randomUUID() + '.restore.tmp';
    const previous = target + '.' + randomUUID() + '.pre-restore.tmp';
    let previousMoved = false;
    try {
      await cp(source, temporary, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
      const targetInfo = await lstat(target).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
      if (targetInfo) {
        if (!targetInfo.isDirectory() || targetInfo.isSymbolicLink()) throw new Error('Current local document storage is not a safe directory.');
        await rename(target, previous);
        previousMoved = true;
      }
      await rename(temporary, target);
      await chmod(target, 0o700).catch(() => undefined);
      if (previousMoved) await rm(previous, { recursive: true, force: true });
    } catch (error) {
      await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
      if (previousMoved) {
        await rm(target, { recursive: true, force: true }).catch(() => undefined);
        await rename(previous, target).catch(() => undefined);
      }
      throw error;
    } finally {
      await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function restoreFlatStateFromSafety(
    safetyDirectory: string,
    targetDirectory: string,
    previouslyPresent: FlatStateSnapshot,
  ): Promise<void> {
    await mkdir(targetDirectory, { recursive: true, mode: 0o700 });
    for (const name of files) {
      const target = join(targetDirectory, name);
      if (!previouslyPresent.files.has(name)) {
        await rm(target, { force: true });
        continue;
      }
      const temporary = target + '.' + randomUUID() + '.rollback.tmp';
      try {
        await copyFile(join(safetyDirectory, name), temporary);
        await chmod(temporary, 0o600).catch(() => undefined);
        await rename(temporary, target);
        await chmod(target, 0o600).catch(() => undefined);
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
    }
    const targetDocuments = join(targetDirectory, 'documents');
    if (!previouslyPresent.documentsPresent) {
      await rm(targetDocuments, { recursive: true, force: true });
      return;
    }
    const temporary = targetDocuments + '.' + randomUUID() + '.rollback.tmp';
    const previous = targetDocuments + '.' + randomUUID() + '.rollback-previous.tmp';
    let previousMoved = false;
    try {
      await cp(join(safetyDirectory, 'documents'), temporary, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
      const targetInfo = await lstat(targetDocuments).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
      if (targetInfo) {
        if (!targetInfo.isDirectory() || targetInfo.isSymbolicLink()) throw new Error('Current local document storage is not a safe directory.');
        await rename(targetDocuments, previous);
        previousMoved = true;
      }
      await rename(temporary, targetDocuments);
      if (previousMoved) await rm(previous, { recursive: true, force: true });
    } catch (error) {
      await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
      if (previousMoved) {
        await rm(targetDocuments, { recursive: true, force: true }).catch(() => undefined);
        await rename(previous, targetDocuments).catch(() => undefined);
      }
      throw error;
    }
  }

  async function replaceDirectory(sourceDirectory: string, targetDirectory: string): Promise<void> {
    const parent = dirname(targetDirectory);
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const temporary = targetDirectory + '.' + randomUUID() + '.restore.tmp';
    const previous = targetDirectory + '.' + randomUUID() + '.pre-restore.tmp';
    let previousMoved = false;
    try {
      await cp(sourceDirectory, temporary, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
      const targetInfo = await lstat(targetDirectory).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
      if (targetInfo) {
        if (!targetInfo.isDirectory() || targetInfo.isSymbolicLink()) throw new Error('Current budget state directory is unsafe.');
        await rename(targetDirectory, previous);
        previousMoved = true;
      }
      await rename(temporary, targetDirectory);
      await chmod(targetDirectory, 0o700).catch(() => undefined);
      if (previousMoved) await rm(previous, { recursive: true, force: true });
    } catch (error) {
      await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
      if (previousMoved) {
        await rm(targetDirectory, { recursive: true, force: true }).catch(() => undefined);
        await rename(previous, targetDirectory).catch(() => undefined);
      }
      throw error;
    }
  }

  // Only modify the private extracted copy, after manifest validation and before installation.
  async function migratePartition(directory: string, stateFiles: readonly BackupManifestFile[]): Promise<void> {
    if (!stateFiles.some((file) => file.name === 'statement-inbox.json')) return;
    const path = join(directory, 'statement-inbox.json');
    const state = migrateStatementInboxForRestore(JSON.parse(await readFile(path, 'utf8')) as unknown);
    await writeFile(path, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  }

  async function installAppState(bundle: string, manifest: BackupManifest): Promise<void> {
    const sourceDirectory = join(bundle, appStateRoot);
    if (manifest.schemaVersion === 1 || manifest.schemaVersion === 2) {
      const partitionsDirectory = join(appDataDir, 'budgets');
      const partitionsInfo = await lstat(partitionsDirectory).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
      if (partitionsInfo) {
        if (!partitionsInfo.isDirectory() || partitionsInfo.isSymbolicLink()) {
          throw new Error('Current budget partition directory is unsafe; refusing a flat legacy restore.');
        }
        if ((await readdir(partitionsDirectory)).length > 0) {
          throw new Error('Unpartitioned v1/v2 backups cannot be fully restored over existing budget partitions. Preserve the current partitions and restore only in an empty state directory.');
        }
      }
      const ownerPath = join(appDataDir, '.legacy-state-owner.json');
      if (await lstat(ownerPath).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error))) {
        throw new Error('Unpartitioned v1/v2 backups cannot be fully restored while legacy state ownership is already assigned.');
      }
      await installFlatState(
        sourceDirectory,
        legacyDataDir,
        manifest.personalBudgetState.files ?? [],
        manifest.schemaVersion === 2 ? manifest.personalBudgetState.documents : undefined,
        manifest.schemaVersion === 1,
      );
      return;
    }

    const legacy = manifest.personalBudgetState.legacy!;
    for (const partition of manifest.personalBudgetState.budgets ?? []) {
      await migratePartition(join(sourceDirectory, partition.directory), partition.files);
    }
    await installFlatState(
      join(sourceDirectory, legacy.directory),
      legacyDataDir,
      legacy.files,
      legacy.documents,
    );
    const partitionsSource = join(sourceDirectory, 'budgets');
    const partitionsTarget = join(appDataDir, 'budgets');
    await replaceDirectory(partitionsSource, partitionsTarget);

    const ownerPath = join(appDataDir, '.legacy-state-owner.json');
    const ownerKey = manifest.personalBudgetState.legacyOwnerBudgetKey ?? null;
    if (ownerKey === null) {
      await rm(ownerPath, { force: true });
    } else {
      const temporary = ownerPath + '.' + randomUUID() + '.restore.tmp';
      try {
        await writeFile(temporary, JSON.stringify({ version: 1, budgetKey: ownerKey }) + '\n', { flag: 'wx', mode: 0o600 });
        await chmod(temporary, 0o600).catch(() => undefined);
        await rename(temporary, ownerPath);
        await chmod(ownerPath, 0o600).catch(() => undefined);
      } finally { await rm(temporary, { force: true }).catch(() => undefined); }
    }
  }

  async function restoreAppStateFromSafety(safetyDirectory: string, previouslyPresent: AppStateSnapshot): Promise<void> {
    await restoreFlatStateFromSafety(join(safetyDirectory, 'legacy'), legacyDataDir, previouslyPresent.legacy);
    const targetBudgets = join(appDataDir, 'budgets');
    if (!previouslyPresent.budgetsPresent) {
      await rm(targetBudgets, { recursive: true, force: true });
    } else {
      await replaceDirectory(join(safetyDirectory, 'budgets'), targetBudgets);
    }
    const ownerPath = join(appDataDir, '.legacy-state-owner.json');
    if (!previouslyPresent.legacyOwnerPresent) {
      await rm(ownerPath, { force: true });
    } else {
      const temporary = ownerPath + '.' + randomUUID() + '.rollback.tmp';
      try {
        await copyFile(join(safetyDirectory, '.legacy-state-owner.json'), temporary);
        await chmod(temporary, 0o600).catch(() => undefined);
        await rename(temporary, ownerPath);
        await chmod(ownerPath, 0o600).catch(() => undefined);
      } finally { await rm(temporary, { force: true }).catch(() => undefined); }
    }
  }

  async function restoreSelectedBudgetPartition(
    extracted: ExtractedBudgetBundle,
    budgetKey: string,
  ): Promise<{ appStateSafetyCopy: string }> {
    if (extracted.manifest.schemaVersion !== 3 && extracted.manifest.schemaVersion !== 4) {
      throw new Error('Selective budget restore requires a partitioned schema v3 or v4 backup. Preserve older archives; full legacy restore is unsupported.');
    }
    const partition = extracted.manifest.personalBudgetState.budgets?.filter((item) => item.key === budgetKey) ?? [];
    if (partition.length !== 1) throw new Error('The requested budget partition is not present exactly once in this backup.');
    const budgetsRoot = join(appDataDir, 'budgets');
    await mkdir(budgetsRoot, { recursive: true, mode: 0o700 });
    await assertDirectory(budgetsRoot, 'Current budget partition directory is unsafe.');
    const target = join(budgetsRoot, budgetKey);
    const targetInfo = await lstat(target).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
    if (targetInfo && (!targetInfo.isDirectory() || targetInfo.isSymbolicLink())) {
      throw new Error('The target budget state partition is unsafe.');
    }

    const timestamp = new Date().toISOString().replace(/[-:.]/g, '');
    const safetyCopy = join(appDataDir, '.budget-restore-safety-' + budgetKey + '-' + timestamp);
    await mkdir(safetyCopy, { recursive: true, mode: 0o700 });
    const previous = join(safetyCopy, 'previous-partition');
    const temporary = target + '.' + randomUUID() + '.restore.tmp';
    let moved = false;
    try {
      await migratePartition(join(extracted.bundle, appStateRoot, partition[0]!.directory), partition[0]!.files);
      if (targetInfo) {
        await rename(target, previous);
        moved = true;
      }
      await cp(join(extracted.bundle, appStateRoot, partition[0]!.directory), temporary, {
        recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true,
      });
      await rename(temporary, target);
      await chmod(target, 0o700).catch(() => undefined);
    } catch (error) {
      await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
      if (moved) {
        try {
          await rm(target, { recursive: true, force: true });
          await rename(previous, target);
        } catch {
          const reason = error instanceof Error ? error.message : 'Unknown restore failure';
          throw new Error(reason + '; rollback also failed. Preserve the budget safety copy and inspect the state before retrying.');
        }
      }
      throw error;
    } finally {
      await rm(extracted.stage, { recursive: true, force: true }).catch(() => undefined);
    }
    return { appStateSafetyCopy: safetyCopy };
  }

  return { snapshotAppState, installAppState, restoreAppStateFromSafety, restoreSelectedBudgetPartition };
}
