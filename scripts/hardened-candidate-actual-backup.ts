import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile,
} from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, basename, isAbsolute, relative, resolve, sep, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  checksumSidecarContents, makeBackupFilename,
  validateArchiveEntryTypes, validateArchiveMembers, validateBackupManifest,
} from './hardened-candidate-backup-restore.js';
import type { BackupManifest } from './hardened-candidate-backup-restore.js';
import { buildBudgetStateSnapshot, validateBudgetStateSnapshot } from './hardened-candidate-actual-backup-state-bundle.js';
import { createAppStateRestoreService } from './hardened-candidate-actual-backup-state-restore.js';
import { decryptBackupFile, encryptBackupFile, loadOrCreateBackupKey, readBackupKey } from './hardened-candidate-backup-encryption.js';
import { assertHardenedDataDirectory, assertMatchingBackupRuntime } from './hardened-candidate-actual-runtime-provenance.js';
import type { HardenedRuntimeIdentity } from './hardened-candidate-actual-runtime-provenance.js';
import { assertApprovedRuntime, assertCandidateCliEnvironment, assertRuntimeContainer, assertSyntheticArchivePath, assertSyntheticBackupPaths, runCandidateDocker } from './hardened-candidate-actual-runtime-preflight.js';
import type { ValidatedActualRuntime } from './hardened-candidate-actual-runtime-preflight.js';
import { requireActualDataDirectory, selectRestoreStagingParent } from './hardened-candidate-actual-backup-paths.js';
import { assertFirstBudgetSettledForBackup } from '../services/api/src/first-budget-intent.js';
import { publishVerifiedBackup } from './hardened-candidate-backup-file-publication.js';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const actualDataSetting = process.env.ACTUAL_SERVER_DATA_DIR;
const configuredDataDir = actualDataSetting?.trim() ? resolve(root, actualDataSetting) : undefined;
const legacyDataDir = resolve(root, process.env.ACTUAL_DATA_DIR ?? '.local/actual-api');
const appDataDir = resolve(root, process.env.APP_STATE_DIR ?? './.local/personal-budget-state');
const backupDir = resolve(root, process.env.BACKUP_DIR ?? '.local/backups');
const keyFile = resolve(root, process.env.BACKUP_ENCRYPTION_KEY_FILE ?? '.local/backup-key.bin');
const apiHost = process.env.APP_HOST ?? '127.0.0.1';
const apiPort = Number(process.env.APP_PORT ?? 3000);
const archiveRoot = 'personal-budget-backup';
function pathsOverlap(left: string, right: string): boolean {
  const rel = relative(left, right);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}
if ((configuredDataDir !== undefined && (
      pathsOverlap(configuredDataDir, appDataDir) || pathsOverlap(appDataDir, configuredDataDir) ||
      pathsOverlap(configuredDataDir, legacyDataDir) || pathsOverlap(legacyDataDir, configuredDataDir))) ||
    pathsOverlap(appDataDir, legacyDataDir) || pathsOverlap(legacyDataDir, appDataDir)) {
  throw new Error('Actual server data, Actual SDK cache and Personal Budget application state directories must be separate.');
}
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

interface ExtractedBundle {
  readonly stage: string;
  readonly bundle: string;
  readonly manifest: BundleManifest;
}

async function command(program: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  if (program === 'docker') return runCandidateDocker(root, args);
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
  if (!Number.isSafeInteger(apiPort) || apiPort < 1024 || apiPort > 65535 ||
      !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(apiHost)) {
    throw new Error('Local API host or port is invalid; backup and restore stopped before touching data.');
  }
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

async function waitForActual(timeoutMs = 60_000): Promise<void> {
  const url = process.env.ACTUAL_SERVER_URL ?? 'http://127.0.0.1:5006';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_500), redirect: 'manual' });
      if (response.status < 500) return;
    } catch { /* Actual may still be starting. */ }
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error('Actual Budget did not become ready after start.');
}

async function archiveMembers(archive: string): Promise<string[]> {
  const [listing, detailedListing] = await Promise.all([
    command('tar', ['-tzf', archive]),
    command('tar', ['-tvzf', archive]),
  ]);
  const members = listing.stdout.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  const entries = detailedListing.stdout.split(/\r?\n/).filter(Boolean);
  validateArchiveMembers(members, archiveRoot);
  validateArchiveEntryTypes(entries);
  if (new Set(members).size !== members.length) throw new Error('Backup archive contains duplicate paths.');
  return members;
}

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

async function validateExtractedBundle(bundle: string): Promise<BundleManifest> {
  await assertDirectory(bundle, 'Backup bundle root is missing.');
  await assertDirectory(join(bundle, actualRoot), 'Backup is missing Actual server data.');
  await assertDirectory(join(bundle, appStateRoot), 'Backup is missing Personal Budget state directory.');
  const manifestPath = join(bundle, 'backup-manifest.json');
  const rootEntries = (await readdir(bundle)).sort();
  if (rootEntries.join('|') !== ['actual-server-data', 'backup-manifest.json', 'personal-budget-state'].sort().join('|')) {
    throw new Error('Backup bundle contains unexpected top-level entries.');
  }
  const manifestInfo = await lstat(manifestPath).catch(() => null);
  if (!manifestInfo?.isFile() || manifestInfo.isSymbolicLink()) throw new Error('Backup manifest is missing or unsafe.');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown;
  validateBackupManifest(manifest);
  const typed = manifest as BundleManifest;
  await validateBudgetStateSnapshot(join(bundle, appStateRoot), typed, { assertDirectory, checksumFile });
  return typed;
}

async function extractAndValidate(archive: string, key: Buffer, parent: string): Promise<ExtractedBundle> {
  const info = await stat(archive).catch(() => null);
  if (!info?.isFile()) throw new Error('Encrypted backup archive does not exist.');
  const sidecar = await readFile(archive + '.sha256', 'utf8');
  const [expected, namedFile] = sidecar.trim().split(/\s+/);
  if (!expected || namedFile !== basename(archive) || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error('Backup checksum file is invalid.');
  }
  if (await checksumFile(archive) !== expected) throw new Error('Backup checksum verification failed.');

  const stage = await mkdtemp(join(parent, '.personal-budget-restore-stage-'));
  const plaintext = join(stage, 'verified.tar.gz');
  try {
    await decryptBackupFile(archive, plaintext, key);
    await archiveMembers(plaintext);
    await command('tar', ['-xzf', plaintext, '-C', stage]);
    const bundle = join(stage, archiveRoot);
    const manifest = await validateExtractedBundle(bundle);
    return { stage, bundle, manifest };
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function verifyArchive(archive: string, key: Buffer): Promise<void> {
  const extracted = await extractAndValidate(archive, key, dirname(archive));
  await rm(extracted.stage, { recursive: true, force: true });
}

async function backup(): Promise<string> {
  const dataDir = requireActualDataDirectory(configuredDataDir);
  const runtime = await assertApprovedRuntime(root, dataDir);
  if (runtime.synthetic) {
    await assertSyntheticBackupPaths({ legacyData: legacyDataDir, appState: appDataDir, backupDirectory: backupDir, keyFile });
  }
  await assertRuntimeContainer(root, runtime, dataDir, 'running');
  await assertHardenedDataDirectory(dataDir, false);
  await assertApiStopped();
  await assertFirstBudgetSettledForBackup(appDataDir);
  await mkdir(appDataDir, { recursive: true, mode: 0o700 });
  await assertDirectory(appDataDir, 'Personal Budget application data directory is unsafe.');
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  if (!(await pathExists(keyFile)) && (await readdir(backupDir)).some((name) => name.endsWith('.tar.gz.enc'))) {
    throw new Error('Existing encrypted backups require their original key. Preserve the archives and restore their key before making another backup.');
  }
  const key = await loadOrCreateBackupKey(keyFile);
  const archive = join(backupDir, makeBackupFilename().replace(/\.tar\.gz$/, '-' + randomUUID() + '.tar.gz.enc'));
  const stage = await mkdtemp(join(backupDir, '.backup-stage-'));
  const plaintext = join(stage, 'backup.tar.gz');
  const stagedArchive = join(stage, basename(archive));
  try {
    await command('docker', ['compose', 'stop', 'actual']);
    await assertRuntimeContainer(root, runtime, dataDir, 'stopped');
    await buildBundle(stage, runtime.identity, dataDir);
    await command('tar', ['-czf', plaintext, '-C', stage, archiveRoot]);
    await archiveMembers(plaintext);
    await encryptBackupFile(plaintext, stagedArchive, key);
    const digest = await checksumFile(stagedArchive);
    await writeFile(stagedArchive + '.sha256', checksumSidecarContents(archive, digest), { flag: 'wx', mode: 0o600 });
    await verifyArchive(stagedArchive, key);
    await publishVerifiedBackup(stagedArchive, archive);
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
  try {
    await assertRuntimeContainer(root, runtime, dataDir, 'stopped');
    await command('docker', ['compose', 'start', 'actual']);
    await waitForActual();
    await assertRuntimeContainer(root, runtime, dataDir, 'running');
  } catch (error) {
    await command('docker', ['compose', 'stop', 'actual']).catch(() => undefined);
    const reason = error instanceof Error ? error.message : 'Unknown restart failure';
    throw new Error('Verified archive retained at ' + archive + '; the approved Actual container could not be verified after restarting: ' + reason);
  }
  return archive;
}

async function validateRestoreDestination(archive: string, dataDir: string | undefined): Promise<ValidatedActualRuntime | undefined> {
  const runtime = dataDir !== undefined ? await assertApprovedRuntime(root, dataDir) : undefined;
  if (runtime?.synthetic || (process.env.GITHUB_ACTIONS === 'true' && process.env.NODE_ENV === 'test')) {
    await assertSyntheticBackupPaths({ legacyData: legacyDataDir, appState: appDataDir, backupDirectory: backupDir, keyFile });
    await assertSyntheticArchivePath(archive, backupDir);
  }
  if (runtime && dataDir !== undefined) {
    await assertRuntimeContainer(root, runtime, dataDir, 'optional');
    await assertHardenedDataDirectory(dataDir, true);
  }
  return runtime;
}

async function restore(
  archiveInput: string,
  confirmed: boolean,
  selectedBudgetKey?: string,
): Promise<{ actualSafetyCopy?: string; appStateSafetyCopy?: string }> {
  if (!confirmed) throw new Error('Restoration replaces Actual data and/or app-owned state. Pass --confirm-data-restore explicitly after reviewing the backup.');
  if (!archiveInput) throw new Error('Pass an encrypted archive path: npm run restore:actual -- /path/to/personal-budget-YYYYMMDDTHHMMSSZ.tar.gz.enc --confirm-data-restore');
  if (selectedBudgetKey !== undefined && !/^[a-f0-9]{64}$/.test(selectedBudgetKey)) {
    throw new Error('The selected budget key must be a 64-character lowercase hexadecimal value.');
  }
  const archive = resolve(root, archiveInput);
  if (!archive.endsWith('.tar.gz.enc')) throw new Error('Restore accepts encrypted .tar.gz.enc backups only.');
  const dataDir = selectedBudgetKey === undefined ? requireActualDataDirectory(configuredDataDir) : undefined;
  const runtime = await validateRestoreDestination(archive, dataDir);
  const injectFailure = process.env.PERSONAL_BUDGET_TEST_FAIL_AFTER_RESTORE_SWITCH === '1';
  if (injectFailure && !runtime?.synthetic) throw new Error('Restore failure injection is restricted to the isolated synthetic runtime.');
  await assertApiStopped();
  await assertFirstBudgetSettledForBackup(appDataDir);
  const key = await readBackupKey(keyFile, { preserveMode: true });
  const stagingParent = await selectRestoreStagingParent(archive, appDataDir, dataDir);
  const extracted = await extractAndValidate(archive, key, stagingParent);

  if (selectedBudgetKey !== undefined) {
    try {
      return await stateRestore.restoreSelectedBudgetPartition(extracted, selectedBudgetKey);
    } finally {
      await rm(extracted.stage, { recursive: true, force: true }).catch(() => undefined);
    }
  }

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

  return restoreFullBundle(extracted, runtime, injectFailure, dataDir);
}

async function restoreFullBundle(
  extracted: ExtractedBundle,
  runtime: ValidatedActualRuntime,
  injectFailure: boolean,
  dataDir: string,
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
    previouslyPresent = await stateRestore.snapshotAppState(appStateSafetyCopy);
    currentActualExists = await pathExists(dataDir);
    if (currentActualExists) await assertDirectory(dataDir, 'Current Actual data directory is unsafe.');
    stopAttempted = true;
    await command('docker', ['compose', 'stop', 'actual']);
    await assertRuntimeContainer(root, runtime, dataDir, 'stopped-or-absent');
    stoppedVerified = true;
    if (currentActualExists) {
      await rename(dataDir, actualSafetyCopy);
      oldActualMoved = true;
    }
    await rename(join(extracted.bundle, actualRoot), dataDir);
    newActualMoved = true;
    appStateInstallAttempted = true;
    await stateRestore.installAppState(extracted.bundle, extracted.manifest);
    await assertApprovedRuntime(root, dataDir);
    await assertHardenedDataDirectory(dataDir, false);
    stoppedVerified = false;
    await command('docker', ['compose', 'up', '--no-build', '--pull', 'never', '--force-recreate', '-d', 'actual']);
    await waitForActual();
    await assertRuntimeContainer(root, runtime, dataDir, 'running');
    if (injectFailure) throw new Error('Injected hardened restore verification failure.');
  } catch (error) {
    let rollbackError: unknown;
    try {
      if (stopAttempted && !stoppedVerified) {
        await command('docker', ['compose', 'stop', 'actual']);
        await assertRuntimeContainer(root, runtime, dataDir, 'stopped-or-absent');
        stoppedVerified = true;
      }
      if (newActualMoved) await rename(dataDir, failedActualCopy);
      if (oldActualMoved) await rename(actualSafetyCopy, dataDir);
      if (appStateInstallAttempted && previouslyPresent) await stateRestore.restoreAppStateFromSafety(appStateSafetyCopy, previouslyPresent);
    } catch (restoreFailure) {
      rollbackError = restoreFailure;
    }
    const reason = error instanceof Error ? error.message : 'Unknown restore failure';
    if (rollbackError) throw new Error(reason + '; disk recovery also failed. Preserve the archive and safety copies; inspect Actual before retrying.');
    if (!stopAttempted) throw new Error(reason + '; no Actual runtime change was attempted.');
    throw new Error(reason + '; previous Actual and application state were restored to disk; Actual remains stopped.');
  } finally {
    await rm(extracted.stage, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    ...(oldActualMoved ? { actualSafetyCopy } : {}),
    appStateSafetyCopy,
  };
}

async function main(): Promise<void> {
  assertCandidateCliEnvironment(root);
  await assertFirstBudgetSettledForBackup(appDataDir);
  const action = process.argv[2];
  if (action === 'backup') {
    const archive = await backup();
    process.stdout.write('Verified encrypted Personal Budget backup created: ' + archive + '\n');
    return;
  }
  if (action === 'restore') {
    const keyIndex = process.argv.indexOf('--budget-key');
    const selectedBudgetKey = keyIndex >= 0 ? process.argv[keyIndex + 1] : undefined;
    if (keyIndex >= 0 && (!selectedBudgetKey || selectedBudgetKey.startsWith('--'))) {
      throw new Error('Pass the opaque budget key after --budget-key.');
    }
    const result = await restore(
      process.argv[3] ?? '',
      process.argv.includes('--confirm-data-restore'),
      selectedBudgetKey,
    );
    process.stdout.write(
      selectedBudgetKey
        ? 'Selected Personal Budget partition restored from an authenticated partitioned backup. Actual data and other budget partitions were left unchanged.\n'
        : 'Full restore completed from an authenticated, versioned bundle. Validate the synthetic or local account inventory before use.\n',
    );
    if (result.actualSafetyCopy) process.stdout.write('Previous Actual data preserved at: ' + result.actualSafetyCopy + '\n');
    if (result.appStateSafetyCopy) process.stdout.write('Previous Personal Budget state preserved at: ' + result.appStateSafetyCopy + '\n');
    return;
  }
  throw new Error('Choose backup or restore.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Unknown error';
    process.stderr.write('Personal Budget backup/restore failed: ' + message + '\n');
    process.exitCode = 1;
  });
}
