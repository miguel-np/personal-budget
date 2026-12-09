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
  APP_STATE_FILE_NAMES, checksumSidecarContents, makeBackupFilename, parseRetentionDays,
  validateArchiveEntryTypes, validateArchiveMembers, validateBackupManifest,
} from './backup-restore.js';
import { decryptBackupFile, encryptBackupFile, loadOrCreateBackupKey, readBackupKey } from './backup-encryption.js';
import { listDocumentFilesForBackup, readDocumentFile, readDocumentIndex } from '../services/api/src/documents-store.js';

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

interface ManifestFile {
  readonly name: typeof APP_STATE_FILE_NAMES[number];
  readonly sizeBytes: number;
  readonly sha256: string;
}
interface ManifestDocumentFile {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}
interface BundleManifest {
  readonly format: 'personal-budget-backup';
  readonly schemaVersion: 1 | 2 | 3;
  readonly createdAt: string;
  readonly actualServerData: { readonly root: 'actual-server-data' };
  readonly personalBudgetState: {
    readonly root: 'personal-budget-state';
    readonly files?: readonly ManifestFile[];
    readonly documents?: { readonly directory: 'documents'; readonly files: readonly ManifestDocumentFile[] };
    readonly legacy?: {
      readonly directory: 'legacy';
      readonly files: readonly ManifestFile[];
      readonly documents: { readonly directory: 'documents'; readonly files: readonly ManifestDocumentFile[] };
    };
    readonly budgets?: readonly {
      readonly key: string;
      readonly directory: string;
      readonly files: readonly ManifestFile[];
      readonly documents: { readonly directory: 'documents'; readonly files: readonly ManifestDocumentFile[] };
    }[];
    readonly legacyOwnerBudgetKey?: string | null;
  };
}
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

async function hashStateFile(path: string, name: typeof APP_STATE_FILE_NAMES[number]): Promise<ManifestFile> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('App-owned state must be a regular file: ' + name);
  const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown;
  if (parsed === null || typeof parsed !== 'object') throw new Error('App-owned state is not a JSON object: ' + name);
  return { name, sizeBytes: info.size, sha256: await checksumFile(path) };
}

interface StateDirectoryInventory {
  readonly files: readonly ManifestFile[];
  readonly documents: readonly ManifestDocumentFile[];
}
async function copyOwnedStateDirectory(sourceDirectory: string, targetDirectory: string): Promise<StateDirectoryInventory> {
  await assertDirectory(sourceDirectory, 'Personal Budget state partition is missing or unsafe.');
  await mkdir(targetDirectory, { recursive: true, mode: 0o700 });
  const files: ManifestFile[] = [];
  for (const name of APP_STATE_FILE_NAMES) {
    const source = join(sourceDirectory, name);
    const info = await lstat(source).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
    if (!info) continue;
    if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024 * 1024) {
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

async function buildBundle(stage: string): Promise<string> {
  const bundle = join(stage, archiveRoot);
  const actualSnapshot = join(bundle, actualRoot);
  const appSnapshot = join(bundle, appStateRoot);
  const legacySnapshot = join(appSnapshot, 'legacy');
  const budgetsSnapshot = join(appSnapshot, 'budgets');
  await mkdir(bundle, { recursive: true, mode: 0o700 });
  await mkdir(appSnapshot, { recursive: true, mode: 0o700 });
  await assertDirectory(dataDir, 'Actual server data directory is missing or unsafe.');
  await mkdir(legacyDataDir, { recursive: true, mode: 0o700 });
  await assertDirectory(legacyDataDir, 'Legacy Actual SDK cache directory is unsafe.');
  await mkdir(appDataDir, { recursive: true, mode: 0o700 });
  await assertDirectory(appDataDir, 'Personal Budget application state directory is unsafe.');
  await cp(dataDir, actualSnapshot, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });

  const legacyInventory = await copyOwnedStateDirectory(legacyDataDir, legacySnapshot);
  await mkdir(budgetsSnapshot, { recursive: true, mode: 0o700 });
  const sourceBudgets = join(appDataDir, 'budgets');
  await mkdir(sourceBudgets, { recursive: true, mode: 0o700 });
  await assertDirectory(sourceBudgets, 'Personal Budget budget partition directory is unsafe.');
  const budgetNames = await readdir(sourceBudgets);
  const partitions: Array<{
    key: string;
    directory: string;
    files: readonly ManifestFile[];
    documents: { directory: 'documents'; files: readonly ManifestDocumentFile[] };
  }> = [];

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
    const inventory = await copyOwnedStateDirectory(source, target);
    await copyFile(markerPath, join(target, '.personal-budget-context.json'));
    await chmod(join(target, '.personal-budget-context.json'), 0o600).catch(() => undefined);
    partitions.push({
      key,
      directory: 'budgets/' + key,
      files: inventory.files,
      documents: { directory: 'documents', files: inventory.documents },
    });
  }

  const manifest: BundleManifest = {
    format: 'personal-budget-backup',
    schemaVersion: 3,
    createdAt: new Date().toISOString(),
    actualServerData: { root: actualRoot },
    personalBudgetState: {
      root: appStateRoot,
      legacy: {
        directory: 'legacy',
        files: legacyInventory.files,
        documents: { directory: 'documents', files: legacyInventory.documents },
      },
      budgets: partitions,
      legacyOwnerBudgetKey: await readLegacyOwnerBudgetKey(),
    },
    exclusions: [
      'Secret configuration (.env), backup keys, encrypted backup archives and logs.',
      'Unmanaged ACTUAL_DATA_DIR contents belonging to @actual-app/api; only the explicitly inventoried legacy state and budget-owned Personal Budget stores/documents are included.',
      'Temporary imports, downloaded AI models, node_modules, caches and other regenerable runtime files.',
      'External Ollama models, Docker images, environment variables and credentials.',
    ],
  };
  validateBackupManifest(manifest);
  await writeFile(join(bundle, 'backup-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return bundle;
}

async function validateStateDirectory(
  stateDirectory: string,
  files: readonly ManifestFile[],
  documents: { readonly directory: 'documents'; readonly files: readonly ManifestDocumentFile[] } | undefined,
  budgetKey?: string,
): Promise<void> {
  await assertDirectory(stateDirectory, 'Backup Personal Budget state directory is missing or unsafe.');
  const expectedFiles = new Set(files.map((file) => file.name));
  const expectedEntries = new Set([
    ...expectedFiles,
    ...(documents ? ['documents'] : []),
    ...(budgetKey ? ['.personal-budget-context.json'] : []),
  ]);
  const actualEntries = await readdir(stateDirectory);
  if (actualEntries.length !== expectedEntries.size || actualEntries.some((name) => !expectedEntries.has(name)) ||
      files.length !== expectedFiles.size) {
    throw new Error('Backup Personal Budget state inventory does not match its manifest.');
  }
  for (const file of files) {
    const path = join(stateDirectory, file.name);
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== file.sizeBytes ||
        await checksumFile(path) !== file.sha256) {
      throw new Error('Backup Personal Budget state failed semantic integrity validation: ' + file.name);
    }
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Backup state JSON is invalid: ' + file.name);
    }
  }

  if (budgetKey) {
    const markerPath = join(stateDirectory, '.personal-budget-context.json');
    const markerInfo = await lstat(markerPath);
    if (!markerInfo.isFile() || markerInfo.isSymbolicLink() || markerInfo.size > 4_096) {
      throw new Error('Backup partition identity marker is unsafe.');
    }
    const marker = JSON.parse(await readFile(markerPath, 'utf8')) as { version?: unknown; budgetKey?: unknown };
    if (marker.version !== 1 || marker.budgetKey !== budgetKey) {
      throw new Error('Backup partition identity marker does not match its manifest.');
    }
  }

  if (documents) {
    const documentsDirectory = join(stateDirectory, 'documents');
    await assertDirectory(documentsDirectory, 'Backup local document directory is missing or unsafe.');
    const index = await readDocumentIndex(stateDirectory);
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
      const content = await readDocumentFile(stateDirectory, record);
      if (content.length !== file.sizeBytes ||
          await checksumFile(join(documentsDirectory, record.fileName)) !== file.sha256) {
        throw new Error('Backup document failed semantic integrity validation.');
      }
    }
  }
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
  const stateDirectory = join(bundle, appStateRoot);

  if (typed.schemaVersion === 1 || typed.schemaVersion === 2) {
    const files = typed.personalBudgetState.files ?? [];
    const documents = typed.schemaVersion === 2 ? typed.personalBudgetState.documents : undefined;
    await validateStateDirectory(stateDirectory, files, documents);
    return typed;
  }

  const expectedRootEntries = ['budgets', 'legacy'];
  const actualRootEntries = (await readdir(stateDirectory)).sort();
  if (actualRootEntries.join('|') !== expectedRootEntries.join('|')) {
    throw new Error('Backup partition root inventory does not match its manifest.');
  }
  const legacy = typed.personalBudgetState.legacy!;
  await validateStateDirectory(join(stateDirectory, legacy.directory), legacy.files, legacy.documents);

  const expectedBudgetKeys = new Set((typed.personalBudgetState.budgets ?? []).map((partition) => partition.key));
  const budgetsDirectory = join(stateDirectory, 'budgets');
  await assertDirectory(budgetsDirectory, 'Backup budget partition directory is missing or unsafe.');
  const actualBudgetKeys = await readdir(budgetsDirectory);
  if (actualBudgetKeys.length !== expectedBudgetKeys.size ||
      actualBudgetKeys.some((key) => !expectedBudgetKeys.has(key))) {
    throw new Error('Backup budget partition inventory does not match its manifest.');
  }
  for (const partition of typed.personalBudgetState.budgets ?? []) {
    await validateStateDirectory(
      join(stateDirectory, partition.directory),
      partition.files,
      partition.documents,
      partition.key,
    );
  }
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

interface FlatStateSnapshot {
  readonly files: ReadonlySet<string>;
  readonly documentsPresent: boolean;
}
interface AppStateSnapshot {
  readonly legacy: FlatStateSnapshot;
  readonly budgetsPresent: boolean;
  readonly legacyOwnerPresent: boolean;
}
async function snapshotFlatState(sourceDirectory: string, safetyDirectory: string): Promise<FlatStateSnapshot> {
  await mkdir(safetyDirectory, { recursive: true, mode: 0o700 });
  const present = new Set<string>();
  for (const name of APP_STATE_FILE_NAMES) {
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
  files: readonly ManifestFile[],
  documents: { readonly directory: 'documents'; readonly files: readonly ManifestDocumentFile[] } | undefined,
  preserveUnlistedV1Files = false,
): Promise<void> {
  await mkdir(targetDirectory, { recursive: true, mode: 0o700 });
  const included = new Set(files.map((file) => file.name));
  for (const name of APP_STATE_FILE_NAMES) {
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
  if (documents) {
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
}

async function restoreFlatStateFromSafety(
  safetyDirectory: string,
  targetDirectory: string,
  previouslyPresent: FlatStateSnapshot,
): Promise<void> {
  await mkdir(targetDirectory, { recursive: true, mode: 0o700 });
  for (const name of APP_STATE_FILE_NAMES) {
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
  } else {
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

async function installAppState(bundle: string, manifest: BundleManifest): Promise<void> {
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
  extracted: ExtractedBundle,
  budgetKey: string,
): Promise<{ appStateSafetyCopy: string }> {
  if (extracted.manifest.schemaVersion !== 3) {
    throw new Error('Selective budget restore requires backup schema v3; restore the full legacy archive to preserve its original meaning.');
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
      await rm(target, { recursive: true, force: true }).catch(() => undefined);
      await rename(previous, target).catch(() => undefined);
    }
    throw error;
  } finally {
    await rm(extracted.stage, { recursive: true, force: true }).catch(() => undefined);
  }
  return { appStateSafetyCopy: safetyCopy };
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
      return await restoreSelectedBudgetPartition(extracted, selectedBudgetKey);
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
    previouslyPresent = await snapshotAppState(appStateSafetyCopy);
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
    await installAppState(extracted.bundle, extracted.manifest);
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
      if (previouslyPresent) await restoreAppStateFromSafety(appStateSafetyCopy, previouslyPresent);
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
