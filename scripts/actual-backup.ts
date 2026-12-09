import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  chmod, cp, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile,
} from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, basename, isAbsolute, relative, resolve, sep, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  checksumSidecarContents, makeBackupFilename, parseRetentionDays,
  validateArchiveEntryTypes, validateArchiveMembers,
} from './backup-restore.js';
import type { BackupManifest } from './backup-restore.js';
import { buildBudgetStateSnapshot, validateBudgetStateSnapshot } from './actual-backup-state-bundle.js';
import { createAppStateRestoreService } from './actual-backup-state-restore.js';
import { decryptBackupFile, encryptBackupFile, loadOrCreateBackupKey, readBackupKey } from './backup-encryption.js';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = resolve(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const dataDir = resolve(root, process.env.ACTUAL_SERVER_DATA_DIR ?? '.local/actual-server-data');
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
if (pathsOverlap(dataDir, appDataDir) || pathsOverlap(appDataDir, dataDir) ||
    pathsOverlap(dataDir, legacyDataDir) || pathsOverlap(legacyDataDir, dataDir) ||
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

async function buildBundle(stage: string): Promise<string> {
  const bundle = join(stage, archiveRoot);
  const actualSnapshot = join(bundle, actualRoot);
  const appSnapshot = join(bundle, appStateRoot);
  await mkdir(bundle, { recursive: true, mode: 0o700 });
  await assertDirectory(dataDir, 'Actual server data directory is missing or unsafe.');
  await cp(dataDir, actualSnapshot, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });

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
    schemaVersion: 3,
    createdAt: new Date().toISOString(),
    actualServerData: { root: actualRoot },
    personalBudgetState,
    exclusions: [
      'Secret configuration (.env), backup keys, encrypted backup archives and logs.',
      'Unmanaged ACTUAL_DATA_DIR contents belonging to @actual-app/api; only the explicitly inventoried legacy state and budget-owned Personal Budget stores/documents are included.',
      'Temporary imports, downloaded AI models, node_modules, caches and other regenerable runtime files.',
      'External Ollama models, Docker images, environment variables and credentials.',
    ],
  };
  await writeFile(join(bundle, 'backup-manifest.json'), JSON.stringify(manifest, null, 2) + '\\n', { flag: 'wx', mode: 0o600 });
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
  const { validateBackupManifest } = await import('./backup-restore.js');
  validateBackupManifest(manifest);
  const typed = manifest as BundleManifest;
  await validateBudgetStateSnapshot(join(bundle, appStateRoot), typed, { assertDirectory, checksumFile, isMissing });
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

async function pruneOldBackups(): Promise<void> {
  const retentionDays = parseRetentionDays(process.env.BACKUP_RETENTION_DAYS);
  const cutoff = Date.now() - retentionDays * 86_400_000;
  const entries = await readdir(backupDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !/^personal-budget-.*\.tar\.gz\.enc$/.test(entry.name)) continue;
    const archive = join(backupDir, entry.name);
    const info = await stat(archive);
    if (info.mtimeMs < cutoff) {
      await rm(archive, { force: true });
      await rm(archive + '.sha256', { force: true });
    }
  }
}

async function backup(): Promise<string> {
  await assertApiStopped();
  await assertDirectory(dataDir, 'Actual server data directory is missing or unsafe.');
  await mkdir(appDataDir, { recursive: true, mode: 0o700 });
  await assertDirectory(appDataDir, 'Personal Budget application data directory is unsafe.');
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  const key = await loadOrCreateBackupKey(keyFile);
  const archive = join(backupDir, makeBackupFilename().replace(/\.tar\.gz$/, '.tar.gz.enc'));
  const stage = await mkdtemp(join(backupDir, '.backup-stage-'));
  const plaintext = join(stage, 'backup.tar.gz');
  let serviceStopped = false;
  try {
    await command('docker', ['compose', 'stop', 'actual']);
    serviceStopped = true;
    await buildBundle(stage);
    await command('tar', ['-czf', plaintext, '-C', stage, archiveRoot]);
    await archiveMembers(plaintext);
    await encryptBackupFile(plaintext, archive, key);
    await chmod(archive, 0o600).catch(() => undefined);
    const digest = await checksumFile(archive);
    await writeFile(archive + '.sha256', checksumSidecarContents(archive, digest), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    await rm(archive, { force: true }).catch(() => undefined);
    await rm(archive + '.sha256', { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    if (serviceStopped) {
      await command('docker', ['compose', 'up', '-d', 'actual']);
      await waitForActual();
    }
  }
  try {
    await verifyArchive(archive, key);
    await pruneOldBackups();
    return archive;
  } catch (error) {
    await rm(archive, { force: true }).catch(() => undefined);
    await rm(archive + '.sha256', { force: true }).catch(() => undefined);
    throw error;
  }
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
  await assertApiStopped();
  const key = await readBackupKey(keyFile);
  const extracted = await extractAndValidate(archive, key, dirname(dataDir));

  if (selectedBudgetKey !== undefined) {
    try {
      return await stateRestore.restoreSelectedBudgetPartition(extracted, selectedBudgetKey);
    } finally {
      await rm(extracted.stage, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  await mkdir(dirname(dataDir), { recursive: true, mode: 0o700 });
  const timestamp = new Date().toISOString().replace(/[-:.]/g, '');
  const actualSafetyCopy = dataDir + '.pre-restore-' + timestamp;
  const appStateSafetyCopy = appDataDir + '.pre-restore-' + timestamp;
  let previouslyPresent: AppStateSnapshot | null = null;
  let currentActualExists = false;
  let actualStopped = false;
  let oldActualMoved = false;
  let newActualMoved = false;
  try {
    previouslyPresent = await stateRestore.snapshotAppState(appStateSafetyCopy);
    currentActualExists = await pathExists(dataDir);
    if (currentActualExists) await assertDirectory(dataDir, 'Current Actual data directory is unsafe.');
    await command('docker', ['compose', 'stop', 'actual']);
    actualStopped = true;
    if (currentActualExists) {
      await rename(dataDir, actualSafetyCopy);
      oldActualMoved = true;
    }
    await rename(join(extracted.bundle, actualRoot), dataDir);
    newActualMoved = true;
    await stateRestore.installAppState(extracted.bundle, extracted.manifest);
    await command('docker', ['compose', 'up', '-d', 'actual']);
    actualStopped = false;
    await waitForActual();
  } catch (error) {
    let rollbackError: unknown;
    try {
      if (!actualStopped) {
        await command('docker', ['compose', 'stop', 'actual']);
        actualStopped = true;
      }
      if (newActualMoved) await rm(dataDir, { recursive: true, force: true });
      if (oldActualMoved) await rename(actualSafetyCopy, dataDir);
      if (previouslyPresent) await stateRestore.restoreAppStateFromSafety(appStateSafetyCopy, previouslyPresent);
      if (actualStopped) {
        await command('docker', ['compose', 'up', '-d', 'actual']);
        actualStopped = false;
        await waitForActual();
      }
    } catch (restoreFailure) {
      rollbackError = restoreFailure;
    }
    const reason = error instanceof Error ? error.message : 'Unknown restore failure';
    if (rollbackError) throw new Error(reason + '; rollback also failed. Preserve both safety copies and inspect Actual before retrying.');
    throw new Error(reason + '; previous Actual and application state were restored.');
  } finally {
    await rm(extracted.stage, { recursive: true, force: true }).catch(() => undefined);
    if (actualStopped) await command('docker', ['compose', 'up', '-d', 'actual']).catch(() => undefined);
  }
  return {
    ...(oldActualMoved ? { actualSafetyCopy } : {}),
    appStateSafetyCopy,
  };
}

async function main(): Promise<void> {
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
        ? 'Selected Personal Budget partition restored from an authenticated schema v3 backup. Actual data and other budget partitions were left unchanged.\n'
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
