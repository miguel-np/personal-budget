import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  cp, lstat, mkdir, open, rename, rm, writeFile, type FileHandle,
} from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  checksumSidecarContents, makeBackupFilename,
} from './backup-restore.js';
import type { BackupManifest } from './backup-restore.js';
import { buildBudgetStateSnapshot, verifyInstalledBudgetState } from './actual-backup-state-bundle.js';
import { archiveMembers as validateArchiveMembers, extractAndValidateBackup, type ExtractedBackupBundle as ExtractedBundle } from './backup-bundle-validation.js';
import { createAppStateRestoreService, RestoreCacheUnsafeError } from './actual-backup-state-restore.js';
import { encryptBackupFile, readBackupKey } from './backup-encryption.js';
import { assertHardenedDataDirectory, assertMatchingBackupRuntime } from './actual-runtime-provenance.js';
import type { HardenedRuntimeIdentity } from './actual-runtime-provenance.js';
import { assertApprovedRuntime, assertRuntimeContainer, assertApprovedArchivePath, assertApprovedBackupPaths, inspectApprovedContainer, readApprovedLocalConfig, runApprovedDocker } from './actual-runtime-preflight.js';
import type { ValidatedActualRuntime } from './actual-runtime-preflight.js';
import { assertExistingBudgetPartition, selectRestoreStagingParent } from './actual-backup-paths.js';
import { assertFreshInitializationComplete } from './actual-fresh-initialization.js';
import { parseActualBackupIntent } from './actual-backup-intent.js';
import { assertActualRuntimeLockHeld, withActualRuntimeLock, withActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import type { ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import { assertFirstBudgetSettledForBackup } from '../services/api/src/first-budget-intent.js';
import { publishDurableBackupPair, retireDurableBackupStage } from './backup-durable-publication.js';
import { assertStandaloneBackupClear, assertStandaloneKeyUnchanged, prepareCanonicalBackupStage, readOrInitializeStandaloneKey } from './actual-backup-work.js';
import { supervisedBackupGuard, type SupervisedBackupRequest, type CanonicalArchivePublicationGuard, type BackupRestartGuard } from './actual-supervised-backup.js';
import { assertVerifiedApprovedRestoreSafety,assertApprovedRestoreJournalAuthority,markApprovedRestoreSafetyUncertain } from './approved-restore-journal.js';
import { approvedRestoreSafetyGuard } from './actual-restore-safety.js';
import { waitForApprovedActual } from './actual-runtime-ready.js';
import { backupExpiresAt } from '../packages/app-config/src/index.js';
import type { BackupArchiveSelection } from '../services/api/src/backup-archive-selection.js';
import { closeRotationHandles, openPrivateFile, verifyPrivateFile } from './maintenance-rotation-files.js';

type ApprovedBackupConfig = Awaited<ReturnType<typeof readApprovedLocalConfig>>;
interface VerifiedArchive {
  readonly archive:string;readonly manifestHash:string;readonly runtime:ValidatedActualRuntime;
}
/** Private evidence from the canonical publisher, after exact pair retirement.
 * This is not a restore authority or an API-ready/restart proof. */
interface CanonicalPublishedArchive extends VerifiedArchive {
  readonly archiveName:string;readonly digest:string;readonly sizeBytes:number;
}
declare const publishedArchiveBrand:unique symbol;
export interface PublishedSupervisedArchive {readonly [publishedArchiveBrand]:true}
interface SupervisedPublication {
  readonly root:string;
  readonly lease:ActualRuntimeLockLease;
  restart():Promise<VerifiedArchive>;
  restore(selection:BackupArchiveSelection,onRestore:()=>Promise<void>):Promise<{verified:VerifiedArchive;restored:boolean}>;
}
const supervisedPublications=new WeakMap<object,SupervisedPublication>();

function createBackupOperations(root: string, config: ApprovedBackupConfig) {
  const execFileAsync = promisify(execFile);
  const { dataDirectory: configuredDataDir, legacyData: legacyDataDir, appState: appDataDir, backupDirectory: backupDir, keyFile } = config;
  const apiHost = '127.0.0.1';
  const apiPort = 3000;
  const archiveRoot = 'personal-budget-backup';
  const actualRoot = 'actual-server-data';
  const appStateRoot = 'personal-budget-state';
  const stateRestore = createAppStateRestoreService({
    appDataDir,
    legacyDataDir,
    appStateRoot,
    assertDirectory,
    isMissing,
  });

  type BundleManifest = BackupManifest;

  async function command(program: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
    if (program === 'docker') return runApprovedDocker(root, args);
    return execFileAsync(program, args, { cwd: root, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 });
  }
  async function checksumFile(path: string): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest('hex');
  }
  async function assertDirectory(path: string, message: string): Promise<void> {
    const info = await lstat(path).catch(() => null);
    if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error(message);
  }
  async function pathExists(path: string): Promise<boolean> {
    try { await lstat(path); return true; }
    catch (error) { if (isMissing(error)) return false; throw error; }
  }
  function isMissing(error: unknown): boolean {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
  }

  /** A backup must not race the API's local atomic JSON writes. Stop the whole runtime first. */
  async function assertApiStopped(): Promise<void> {
    await new Promise<void>((resolvePromise, reject) => {
      const socket = createConnection({ host: apiHost, port: apiPort });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('Cannot verify that the Personal Budget API is stopped. Stop npm run start:local/dev:api with Ctrl+C and retry.'));
      }, 1_000);
      timer.unref();
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.destroy();
        reject(new Error('Personal Budget API is still listening. Stop npm run start:local/dev:api with Ctrl+C before backup or restore.'));
      });
      socket.once('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        if (error.code === 'ECONNREFUSED') resolvePromise();
        else reject(new Error('Cannot verify that the Personal Budget API is stopped. Stop the local runtime and retry.'));
      });
    });
  }

  const archiveMembers = (archive: string) => validateArchiveMembers(root, archive);

  async function buildBundle(stage: string, runtime: HardenedRuntimeIdentity, dataDir: string): Promise<string> {
    const bundle = join(stage, archiveRoot);
    const actualSnapshot = join(bundle, actualRoot);
    const appSnapshot = join(bundle, appStateRoot);
    await mkdir(bundle, { recursive: true, mode: 0o700 });
    await assertHardenedDataDirectory(dataDir, false);
    await cp(dataDir, actualSnapshot, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    await assertHardenedDataDirectory(actualSnapshot, false);

    const personalBudgetState = await buildBudgetStateSnapshot(appSnapshot, {
      appDataDir,
      legacyDataDir,
      appStateRoot,
      assertDirectory,
      checksumFile,
      isMissing,
    });
    const manifest: BundleManifest = {
      format: 'personal-budget-backup',
      schemaVersion: 4,
      createdAt: new Date().toISOString(),
      actualServerData: { root: actualRoot, runtime },
      personalBudgetState,
      exclusions: [
        'Secret configuration (.env), backup keys, encrypted backup archives and logs.',
        'Unmanaged ACTUAL_DATA_DIR contents belonging to @actual-app/api; only the explicitly inventoried legacy state and budget-owned Personal Budget stores/documents are included.',
        'Temporary imports, downloaded AI models, node_modules, caches and other regenerable runtime files.',
        'External Ollama models, Docker images, environment variables and credentials.',
      ],
    };
    await writeFile(join(bundle, 'backup-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return bundle;
  }

  const extractAndValidate = (archive: string, key: Buffer, parent: string) => extractAndValidateBackup(root, archive, key, parent);

  async function verifyPreparedArchive(archive: string, key: Buffer, work: string, bundle: string, runtime: HardenedRuntimeIdentity): Promise<string> {
    const extracted = await extractAndValidate(archive, key, work);
    if (extracted.manifest.schemaVersion !== 4) throw new Error('Prepared backup must use authenticated v4 provenance.');
    assertMatchingBackupRuntime(extracted.manifest.actualServerData.runtime, runtime);
    await assertHardenedDataDirectory(join(extracted.bundle, actualRoot), false);
    const manifestHash = await checksumFile(join(extracted.bundle, 'backup-manifest.json'));
    if (manifestHash !== await checksumFile(join(bundle, 'backup-manifest.json'))) throw new Error('Authenticated backup manifest changed.');
    // Both plaintext trees are confined to the positively owned work directory.
    return manifestHash;
  }

  async function publishArchive(lease: ActualRuntimeLockLease, supervised?:CanonicalArchivePublicationGuard): Promise<CanonicalPublishedArchive> {
    await assertActualRuntimeLockHeld(root, lease);
    const dataDir = configuredDataDir;
    if(supervised)await supervised.assertWorkspace();
    else await assertStandaloneBackupClear(root, lease, backupDir);
    const runtime = await assertApprovedRuntime(root, dataDir);
    if(supervised)await supervised.assertIntent(runtime.identity);
    await assertRuntimeContainer(root, runtime, dataDir, 'running');
    await assertHardenedDataDirectory(dataDir, false);
    await assertApiStopped();
    await assertFirstBudgetSettledForBackup(appDataDir);
    await mkdir(appDataDir, { recursive: true, mode: 0o700 });
    await assertDirectory(appDataDir, 'Personal Budget application data directory is unsafe.');
    const archiveName = makeBackupFilename().replace(/\.tar\.gz$/, '-' + randomUUID() + '.tar.gz.enc');
    const archive = join(backupDir, archiveName);
    if(supervised)await supervised.planArchive(runtime.identity,archiveName);
    const key = await readOrInitializeStandaloneKey(root, lease, backupDir, keyFile, supervised?.keyExpectation);
    try {
      const prepared = await prepareCanonicalBackupStage(root, lease, backupDir, async (work, stage,stageProof) => {
        const plaintext = join(work, 'backup.tar.gz');
        const stagedArchive = join(stage, archiveName);
        await assertActualRuntimeLockHeld(root, lease);
        await assertApiStopped();
        if(supervised)await supervised.assertPaused(runtime.identity,stageProof);
        await assertStandaloneKeyUnchanged(root,lease,key);
        if(supervised?.assertSourceContinuity)await supervised.assertSourceContinuity(runtime.identity,stageProof);
        await command('docker', ['compose', 'stop', 'actual']);
        await assertRuntimeContainer(root, runtime, dataDir, 'stopped');
        const bundle = await buildBundle(work, runtime.identity, dataDir);
        await command('tar', ['-czf', plaintext, '-C', work, archiveRoot]);
        await archiveMembers(plaintext);
        await encryptBackupFile(plaintext, stagedArchive, key.bytes);
        const digest = await checksumFile(stagedArchive);
        await writeFile(stagedArchive + '.sha256', checksumSidecarContents(archive, digest), { flag: 'wx', mode: 0o600 });
        const manifestHash = await verifyPreparedArchive(stagedArchive, key.bytes, work, bundle, runtime.identity);
        return { digest, manifestHash };
      });
      await assertStandaloneKeyUnchanged(root, lease, key);
      if(supervised){
        await supervised.recordPrepared(runtime.identity,prepared.value,key,prepared.stageProof);
        await supervised.assertPaused(runtime.identity,prepared.stageProof);
        await assertStandaloneKeyUnchanged(root,lease,key);
      }
      if(supervised?.assertSourceContinuity)await supervised.assertSourceContinuity(runtime.identity,prepared.stageProof);
      const pair = await publishDurableBackupPair(root, lease, { stageName: prepared.stageName, archiveName, expectedDigest: prepared.value.digest });
      await assertStandaloneKeyUnchanged(root, lease, key);
      if(supervised){
        await supervised.recordDurablePair(runtime.identity,pair,key,prepared.stageProof);
        await supervised.assertPaused(runtime.identity,prepared.stageProof);
        await assertStandaloneKeyUnchanged(root,lease,key);
      }
      if(supervised?.assertSourceContinuity)await supervised.assertSourceContinuity(runtime.identity,prepared.stageProof);
      await retireDurableBackupStage(root, lease, pair);
      if(supervised)await supervised.assertPaused(runtime.identity);
      await assertStandaloneKeyUnchanged(root, lease, key);
      if(supervised?.afterRetirement)await supervised.afterRetirement(runtime.identity,key);
      return Object.freeze({ archive,archiveName,digest:prepared.value.digest,sizeBytes:pair.sizeBytes,runtime,manifestHash:prepared.value.manifestHash });
    }finally{key.bytes.fill(0);}
  }

  async function restartVerifiedArchive(lease: ActualRuntimeLockLease, verified: VerifiedArchive): Promise<string> {
    const { archive, runtime } = verified;
    const dataDir = configuredDataDir;
    await assertActualRuntimeLockHeld(root, lease);
    let restartAttempted = false;
    try {
      await assertRuntimeContainer(root, runtime, dataDir, 'stopped');
      await assertActualRuntimeLockHeld(root, lease);
      restartAttempted = true;
      await command('docker', ['compose', 'start', 'actual']);
      await assertRuntimeContainer(root, runtime, dataDir, 'running');
      await waitForApprovedActual(root, runtime, dataDir);
      await assertRuntimeContainer(root, runtime, dataDir, 'running');
      await assertActualRuntimeLockHeld(root, lease);
    } catch (error) {
      const leaseValid = await assertActualRuntimeLockHeld(root, lease).then(() => true, () => false);
      if (leaseValid && restartAttempted && await inspectApprovedContainer(root, runtime, dataDir).catch(() => null) === 'running') {
        await command('docker', ['compose', 'stop', 'actual']).catch(() => undefined);
      }
      const reason = error instanceof Error ? error.message : 'Unknown restart failure';
      throw new Error('Verified archive retained at ' + archive + '; the approved Actual container could not be verified after restarting: ' + reason);
    }
    return archive;
  }

  async function backup(lease: ActualRuntimeLockLease): Promise<string> {
    const verified = await publishArchive(lease);
    return restartVerifiedArchive(lease, verified);
  }
  async function restartSupervisedBackup(lease:ActualRuntimeLockLease,guard:BackupRestartGuard,verified:CanonicalPublishedArchive):Promise<VerifiedArchive> {
    await guard.begin(verified.runtime.identity);
    await restartVerifiedArchive(lease,verified);
    return {archive:verified.archive,manifestHash:verified.manifestHash,runtime:verified.runtime};
  }

  async function validateRestoreDestination(archive: string, dataDir: string | undefined): Promise<ValidatedActualRuntime | undefined> {
    if (dataDir === undefined) return undefined;
    const runtime = await assertApprovedRuntime(root, dataDir);
    await assertApprovedArchivePath(archive, backupDir);
    await assertRuntimeContainer(root, runtime, dataDir, 'optional');
    await assertHardenedDataDirectory(dataDir, true);
    return runtime;
  }

  async function prepareRecovery(
    archiveInput: string,
    selectedBudgetKey?: string,
    explicitKeyFile?: string,
  ) {
    const archive = resolve(root, archiveInput);
    const dataDir = selectedBudgetKey === undefined ? configuredDataDir : undefined;
    const runtime = await validateRestoreDestination(archive, dataDir);
    if (selectedBudgetKey !== undefined) await assertExistingBudgetPartition(appDataDir, selectedBudgetKey);
    await assertApiStopped();
    await assertFirstBudgetSettledForBackup(appDataDir);
    const stagingParent = await selectRestoreStagingParent(archive, appDataDir, dataDir);
    const key = await readBackupKey(explicitKeyFile === undefined ? keyFile : resolve(root, explicitKeyFile), { preserveMode: true });
    const extracted = await extractAndValidate(archive, key, stagingParent).finally(() => key.fill(0));

    if (selectedBudgetKey !== undefined) return { kind: 'selected' as const, extracted, selectedBudgetKey };

    if (!runtime || dataDir === undefined) {
      await rm(extracted.stage, { recursive: true, force: true }).catch(() => undefined);
      throw new Error('No approved hardened restore destination is available.');
    }
    try {
      assertMatchingBackupRuntime(extracted.manifest.actualServerData.runtime, runtime.identity);
      await assertHardenedDataDirectory(join(extracted.bundle, actualRoot), false);
    } catch (error) {
      await rm(extracted.stage, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }

    return { kind: 'full' as const, extracted, runtime, dataDir };
  }

  async function verify(archive: string): Promise<void> {
    const { extracted } = await prepareRecovery(archive);
    await rm(extracted.stage, { recursive: true, force: true });
  }

  async function restore(archive: string, selectedBudgetKey?: string, explicitKeyFile?: string) {
    if (selectedBudgetKey === undefined) await stateRestore.assertRestoreCacheClear();
    const prepared = await prepareRecovery(archive, selectedBudgetKey, explicitKeyFile);
    if (prepared.kind === 'full') return restoreFullBundle(prepared.extracted, prepared.runtime, prepared.dataDir);
    try {
      return await stateRestore.restoreSelectedBudgetPartition(prepared.extracted, prepared.selectedBudgetKey);
    } finally {
      await rm(prepared.extracted.stage, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function restoreAfterSafetyCopy(lease:ActualRuntimeLockLease, guard:BackupRestartGuard, safety:CanonicalPublishedArchive,
    request:SupervisedBackupRequest, selection:BackupArchiveSelection, onRestore:()=>Promise<void>) {
    const expires = backupExpiresAt(selection.label);
    let prepared: Awaited<ReturnType<typeof prepareRecovery>> | undefined;
    const handles:FileHandle[]=[];
    try {
      if(expires===null||expires<=Date.now()||selection.label===safety.archiveName)throw Error('Restore source expired or unavailable.');
      const archive = join(backupDir, selection.label);
      const source = await openPrivateFile(archive, BigInt(Number.MAX_SAFE_INTEGER), handles);
      const sidecar = await openPrivateFile(archive+'.sha256', 4096n, handles);
      const originalKey = await openPrivateFile(keyFile, 32n, handles);
      if (originalKey.info.size !== 32n) throw Error('Restore key is unavailable.');
      if(Number(source.info.size)!==selection.sizeBytes || (await source.handle.stat()).mtime.toISOString()!==selection.modifiedAt) {
        throw Error('Restore source changed since review.');
      }
      prepared=await prepareRecovery(archive);
      if(prepared.kind!=='full'||!prepared.extracted.manifest.personalBudgetState.budgets?.some(budget=>budget.key===request.contextKey)) {
        throw Error('Restore source does not contain the active budget partition.');
      }
      await verifyPrivateFile(source);
      await verifyPrivateFile(sidecar);
      await verifyPrivateFile(originalKey);
    } catch {
      if(prepared)await rm(prepared.extracted.stage,{recursive:true});
      prepared=undefined;
    } finally { await closeRotationHandles(handles); }

    if(!prepared||prepared.kind!=='full')return {verified:await restartSupervisedBackup(lease,guard,safety),restored:false};

    try {
      await guard.begin(prepared.runtime.identity);
      await onRestore();
      await assertApiStopped();
      await assertRuntimeContainer(root,prepared.runtime,prepared.dataDir,'stopped');
      // Move the entire old SDK cache aside, including anything the SDK
      // cannot classify. The replacement API can only open a fresh cache.
      const cacheSafety=legacyDataDir+'.pre-restore-'+request.operationId;
      if(await pathExists(cacheSafety))throw Error('The previous Actual cache destination already exists.');
      await assertDirectory(legacyDataDir,'Current Actual API cache directory is unsafe.');
      await rename(legacyDataDir,cacheSafety);
      await mkdir(legacyDataDir,{mode:0o700});
      const parent=await open(dirname(legacyDataDir),'r');
      try { await parent.sync(); } finally { await parent.close(); }
      await restoreFullBundle(prepared.extracted,prepared.runtime,prepared.dataDir,true);
      await stateRestore.assertRestoreCacheClear();
      await hydrateRestoredActualCache(config,request.contextKey);
      return {verified:safety,restored:true};
    } finally {
      await rm(prepared.extracted.stage,{recursive:true,force:true});
    }
  }

  async function restoreFullBundle(
    extracted: ExtractedBundle,
    runtime: ValidatedActualRuntime,
    dataDir: string,
    verifyInstalled = false,
  ): Promise<{ actualSafetyCopy?: string; appStateSafetyCopy: string }> {
    const timestamp = new Date().toISOString().replace(/[-:.]/g, '') + '-' + randomUUID();
    const actualSafetyCopy = dataDir + '.pre-restore-' + timestamp;
    const appStateSafetyCopy = appDataDir + '.pre-restore-' + timestamp;
    const failedActualCopy = dataDir + '.failed-restore-' + timestamp;
    let previouslyPresent: Awaited<ReturnType<typeof stateRestore.snapshotAppState>> | null = null;
    let currentActualExists = false;
    let stopAttempted = false;
    let stoppedVerified = false;
    let oldActualMoved = false;
    let newActualMoved = false;
    let appStateInstallAttempted = false;
    try {
      await assertApiStopped();
      await stateRestore.assertRestoreCacheClear();
      previouslyPresent = await stateRestore.snapshotAppState(appStateSafetyCopy);
      currentActualExists = await pathExists(dataDir);
      if (currentActualExists) await assertDirectory(dataDir, 'Current Actual data directory is unsafe.');
      await stateRestore.assertRestoreCacheClear();
      stopAttempted = true;
      await command('docker', ['compose', 'stop', 'actual']);
      await assertRuntimeContainer(root, runtime, dataDir, 'stopped-or-absent');
      stoppedVerified = true;
      await stateRestore.assertRestoreCacheClear();
      if (currentActualExists) {
        await rename(dataDir, actualSafetyCopy);
        oldActualMoved = true;
      }
      await rename(join(extracted.bundle, actualRoot), dataDir);
      newActualMoved = true;
      await stateRestore.assertRestoreCacheClear();
      appStateInstallAttempted = true;
      await stateRestore.installAppState(extracted.bundle, extracted.manifest);
      if (verifyInstalled) {
        await verifyInstalledBudgetState(join(extracted.bundle, appStateRoot), appDataDir, legacyDataDir, extracted.manifest,
          { assertDirectory, checksumFile });
      }
      await assertApprovedRuntime(root, dataDir);
      await assertHardenedDataDirectory(dataDir, false);
      await assertRuntimeContainer(root, runtime, dataDir, 'stopped-or-absent');
      await command('docker', ['compose', 'create', '--no-build', '--pull', 'never', '--force-recreate', 'actual']);
      await assertRuntimeContainer(root, runtime, dataDir, 'stopped');
      await assertApiStopped();
      await stateRestore.assertRestoreCacheClear();
      stoppedVerified = false;
      await command('docker', ['compose', 'start', 'actual']);
      await assertRuntimeContainer(root, runtime, dataDir, 'running');
      await waitForApprovedActual(root, runtime, dataDir);
      await assertRuntimeContainer(root, runtime, dataDir, 'running');
    } catch (error) {
      let rollbackError: unknown;
      try {
        if (stopAttempted && !stoppedVerified) {
          if (await inspectApprovedContainer(root, runtime, dataDir) === 'running') {
            await command('docker', ['compose', 'stop', 'actual']);
          }
          await assertRuntimeContainer(root, runtime, dataDir, 'stopped-or-absent');
          stoppedVerified = true;
        }
        if (newActualMoved) await rename(dataDir, failedActualCopy);
        if (oldActualMoved) await rename(actualSafetyCopy, dataDir);
        if (appStateInstallAttempted && previouslyPresent) {
          // A late unmanaged file could be inside known documents. Rolling
          // those back recursively would delete it. Preserve both states
          // instead of attempting an unsafe automatic app-state rollback.
          await stateRestore.assertRestoreCacheClear();
          await stateRestore.restoreAppStateFromSafety(appStateSafetyCopy, previouslyPresent);
        }
      } catch (restoreFailure) {
        rollbackError = restoreFailure;
      }
      const reason = error instanceof Error ? error.message : 'Unknown restore failure';
      if (rollbackError instanceof RestoreCacheUnsafeError) {
        throw new Error('La restauración completa no terminó y la recuperación del estado de Personal Budget quedó incompleta. Actual permanece detenido. Conserva los archivos actuales, las copias de seguridad y la clave; no borres la caché local de Actual.');
      }
      if (rollbackError) throw new Error(reason + '; disk recovery also failed. Preserve the archive and safety copies; inspect Actual before retrying.');
      if (!stopAttempted) throw new Error(reason + '; no Actual runtime change was attempted.');
      if (!oldActualMoved && !newActualMoved && !appStateInstallAttempted) throw new Error(reason + '; Actual permanece detenido y no se reemplazaron los datos.');
      throw new Error(reason + '; previous Actual and application state were restored to disk; Actual remains stopped.');
    } finally {
      await rm(extracted.stage, { recursive: true, force: true }).catch(() => undefined);
    }
    return {
      ...(oldActualMoved ? { actualSafetyCopy } : {}),
      appStateSafetyCopy,
    };
  }

  return { backup, verify, restore, publishArchive, restartSupervisedBackup, restoreAfterSafetyCopy };
}

async function hydrateRestoredActualCache(config:ApprovedBackupConfig, activeKey:string):Promise<void> {
  const {createActualApiContract}=await import('@personal-budget/actual-adapter');
  const {opaqueBudgetKey}=await import('../services/api/src/budget-context.js');
  const api=createActualApiContract();
  const password=config.values.ACTUAL_SERVER_PASSWORD;
  await api.init({dataDir:config.legacyData,serverURL:'http://127.0.0.1:5006',...(password?{password}:{})});
  try {
    const remote=(await api.getRemoteBudgets!()).filter(budget=>!budget.deleted&&!budget.encryptKeyId);
    if(!remote.some(budget=>opaqueBudgetKey(budget.fileId)===activeKey)) {
      throw Error('The active restored budget could not be verified in Actual.');
    }
    // The usual selector lists local files only. Download backed-up budgets
    // from the recovered server without reopening the old SDK cache.
    for (const budget of remote) await api.downloadBudget(budget.groupId);
    const local=await api.getBudgets!();
    if(!remote.every(budget=>local.some(item=>item.state!=='remote'&&item.id&&item.cloudFileId===budget.fileId&&item.groupId===budget.groupId))) {
      throw Error('The restored budgets could not be verified in the fresh Actual cache.');
    }
  } finally { await api.shutdownWithoutBudgetSync!(); }
}

type ActualBackupResult =
  | { readonly kind: 'verify' }
  | { readonly kind: 'backup'; readonly archive: string }
  | { readonly kind: 'full-restore' | 'selected-restore'; readonly actualSafetyCopy?: string; readonly appStateSafetyCopy?: string };

async function validateBackupConfiguration(root: string): Promise<ApprovedBackupConfig> {
  const config = await readApprovedLocalConfig(root);
  await assertApprovedBackupPaths(root, config);
  return config;
}

/** No standalone/public flag enters this path. Parent retains the same live
 * owner lease and the current operation's closed API and fenced Vite proof. */
export async function publishApprovedSupervisedBackup(root:string,lease:ActualRuntimeLockLease,request:SupervisedBackupRequest):Promise<PublishedSupervisedArchive> {
  const config=await validateBackupConfiguration(root);
  await assertFreshInitializationComplete(root,config);
  await assertFirstBudgetSettledForBackup(config.appState);
  const operations=createBackupOperations(root,config);
  const guard=supervisedBackupGuard(root,lease,request);
  const verified=await operations.publishArchive(lease,guard.publication);
  const proof=Object.freeze(Object.create(null)) as PublishedSupervisedArchive;
  supervisedPublications.set(proof,{root,lease,restart:()=>operations.restartSupervisedBackup(lease,guard.restart,verified),
    restore:(selection,onRestore)=>operations.restoreAfterSafetyCopy(lease,guard.restart,verified,request,selection,onRestore)});
  return proof;
}
declare const restoreSafetyBrand:unique symbol;
export interface PublishedRestoreSafety {readonly [restoreSafetyBrand]:true}
const restoreSafetyPublications=new WeakMap<object,{root:string;lease:ActualRuntimeLockLease;journal:unknown;verified:CanonicalPublishedArchive}>();
/** Authenticated distinct safety publication leaves the same approved Actual
 * stopped. This token is deliberately incompatible with the backup restart
 * capability; no restoration installation is exposed here. */
export async function publishApprovedRestoreSafety(root:string,lease:ActualRuntimeLockLease,journal:unknown):Promise<PublishedRestoreSafety>{
  const config=await validateBackupConfiguration(root);
  await assertFreshInitializationComplete(root,config);
  await assertFirstBudgetSettledForBackup(config.appState);
  const guard=await approvedRestoreSafetyGuard(root,lease,journal);
  const verified=await createBackupOperations(root,config).publishArchive(lease,guard);
  try{await assertVerifiedApprovedRestoreSafety(root,lease,journal);}
  catch(error){await markApprovedRestoreSafetyUncertain(root,lease,journal).catch(()=>undefined);throw error;}
  const proof=Object.freeze(Object.create(null)) as PublishedRestoreSafety;
  restoreSafetyPublications.set(proof,{root,lease,journal,verified});
  return proof;
}
/** Read-only same-lease proof check for a future separate restore installer.
 * It cannot restart Actual, and copied/foreign tokens never acquire authority. */
export async function assertPublishedRestoreSafety(root:string,lease:ActualRuntimeLockLease,journal:unknown,proof:unknown,expectedPermit:unknown):Promise<void>{
  const binding=proof&&typeof proof==='object'?restoreSafetyPublications.get(proof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.journal!==journal)throw Error('Verified restore safety publication required.');
  await assertApprovedRestoreJournalAuthority(root,lease,journal,expectedPermit);
  try{
    const record=await assertVerifiedApprovedRestoreSafety(root,lease,journal);
    const verified=binding.verified;
    if(record.safety?.name!==verified.archiveName||record.safety.digest!==verified.digest||record.safety.manifestHash!==verified.manifestHash||
       record.safety.sizeBytes!==verified.sizeBytes)throw Error('Restore safety publication changed.');
  }catch(error){restoreSafetyPublications.delete(proof as object);throw error;}
}
export async function restartApprovedSupervisedBackup(root:string,lease:ActualRuntimeLockLease,proof:unknown):Promise<VerifiedArchive> {
  return (await consumeSupervisedBackup(root,lease,proof)).restart();
}
async function consumeSupervisedBackup(root:string,lease:ActualRuntimeLockLease,proof:unknown):Promise<SupervisedPublication> {
  await assertActualRuntimeLockHeld(root,lease);
  const published=proof&&typeof proof==='object'?supervisedPublications.get(proof):undefined;
  if(!published||published.root!==root||published.lease!==lease)throw Error('Verified supervised publication required.');
  supervisedPublications.delete(proof as object);
  return published;
}
export async function restoreApprovedSupervisedBackup(root:string,lease:ActualRuntimeLockLease,proof:unknown,selection:BackupArchiveSelection,
  onRestore:()=>Promise<void>):Promise<{verified:VerifiedArchive;restored:boolean}> {
  return (await consumeSupervisedBackup(root,lease,proof)).restore(selection,onRestore);
}
/** Internal complete canonical slice; the actual parent uses separate
 * publication and restart milestones to report honest durable progress. */
export async function runApprovedSupervisedBackup(root:string,lease:ActualRuntimeLockLease,request:SupervisedBackupRequest):Promise<VerifiedArchive> {
  const proof=await publishApprovedSupervisedBackup(root,lease,request);
  return restartApprovedSupervisedBackup(root,lease,proof);
}

export async function runActualBackupCommand(root: string, args: readonly string[]): Promise<ActualBackupResult> {
  const intent = parseActualBackupIntent(args);
  const initial = await validateBackupConfiguration(root);
  if (intent.kind === 'selected-restore') await assertExistingBudgetPartition(initial.appState, intent.budgetKey);
  if (intent.kind === 'backup') {
    return withActualRuntimeLockLease<ActualBackupResult>(root, async lease => {
      const config = await validateBackupConfiguration(root);
      await assertFreshInitializationComplete(root, config);
      await assertFirstBudgetSettledForBackup(config.appState);
      const operations = createBackupOperations(root, config);
      return { kind: 'backup', archive: await operations.backup(lease) };
    });
  }
  return withActualRuntimeLock<ActualBackupResult>(root, async () => {
    const config = await validateBackupConfiguration(root);
    await assertFreshInitializationComplete(root, config);
    await assertFirstBudgetSettledForBackup(config.appState);
    const operations = createBackupOperations(root, config);
    if (intent.kind === 'verify') {
      await operations.verify(intent.archive);
      return { kind: 'verify' };
    }
    if (intent.kind === 'selected-restore') {
      const result = await operations.restore(intent.archive, intent.budgetKey, intent.keyFile);
      return { kind: intent.kind, ...result };
    }
    const result = await operations.restore(intent.archive);
    return { kind: intent.kind, ...result };
  });
}

async function main(): Promise<void> {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const result = await runActualBackupCommand(root, process.argv.slice(2));
  if (result.kind === 'verify') {
    process.stdout.write('Backup integrity and runtime compatibility verified. No data was restored.\n');
    return;
  }
  if (result.kind === 'backup') {
    process.stdout.write('Verified encrypted Personal Budget backup created: ' + result.archive + '\n');
    return;
  }
  process.stdout.write(
    result.kind === 'selected-restore'
      ? 'Selected Personal Budget partition restored from an authenticated partitioned backup. Actual data and other budget partitions were left unchanged.\n'
      : 'Full restore completed from an authenticated backup of the approved hardened Actual runtime. Validate the financial inventory before normal use.\n',
  );
  if (result.actualSafetyCopy) process.stdout.write('Previous Actual data preserved at: ' + result.actualSafetyCopy + '\n');
  if (result.appStateSafetyCopy) process.stdout.write('Previous Personal Budget state preserved at: ' + result.appStateSafetyCopy + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Unknown error';
    process.stderr.write('Personal Budget backup/restore failed: ' + message + '\n');
    process.exitCode = 1;
  });
}
