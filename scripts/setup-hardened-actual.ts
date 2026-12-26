import { randomBytes, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertApprovedBackupPaths, assertApprovedEnvironment, assertApprovedRuntime, assertEnrollment,
  enrollment, existingActualContainer, hardenedPaths, inspectApprovedContainer, parseApprovedEnvironmentFile, pullApprovedRuntime,
  readApprovedLocalConfig, resolveApprovedRuntimeForHost,
} from './actual-runtime-preflight.js';
import type { ValidatedActualRuntime } from './actual-runtime-preflight.js';
import { createFreshPreparationRecord } from './actual-fresh-initialization.js';
import { assertHardenedDataDirectory } from './actual-runtime-provenance.js';
import { withActualRuntimeLock } from './actual-runtime-lock.mjs';

const expectedPreparedEntries = ['.prepared-runtime.json', 'actual-api', 'actual-server-data', 'app-state', 'backups'];

const defaults = {
  resolveRuntime: resolveApprovedRuntimeForHost,
  readConfig: readApprovedLocalConfig,
  assertPrepared: assertEnrollment,
  assertPaths: assertApprovedBackupPaths,
  assertData: assertHardenedDataDirectory,
  existing: existingActualContainer,
  inspect: inspectApprovedContainer,
  pull: pullApprovedRuntime,
  assertRuntime: assertApprovedRuntime,
};

type SetupDependencies = typeof defaults;

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, (error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  });
}

async function requirePrivateDirectory(path: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() ||
      info.gid !== process.getgid?.() || (info.mode & 0o077) !== 0 || await realpath(path) !== path) {
    throw new Error('An existing local path is not a private regular directory. Preserve it and its data.');
  }
}

async function requireEmpty(path: string): Promise<void> {
  await requirePrivateDirectory(path);
  if ((await readdir(path)).length !== 0) throw new Error('Existing data was found in the proposed new directory. No data will be changed.');
}

async function createPrivateFile(path: string, value: string): Promise<void> {
  const temporary = join(dirname(path), '.actual-prepare-' + randomUUID() + '.tmp');
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(value, 'utf8');
      await handle.sync();
    } finally { await handle.close(); }
    await link(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

export function renderHardenedEnvironment(template: string, root: string, runtime: ValidatedActualRuntime, password?: string): string {
  let rendered = template;
  for (const [name, value] of [
    ['ACTUAL_RUNTIME_PLATFORM', runtime.identity.platform], ['ACTUAL_RUNTIME_USER', runtime.user],
  ] as const) {
    const placeholder = new RegExp('^' + name + '=$', 'gmu');
    if ([...rendered.matchAll(placeholder)].length !== 1) throw new Error('The hardened environment template is invalid.');
    rendered = rendered.replace(placeholder, name + '=' + value);
  }
  if (password !== undefined) {
    if (!/^[a-f0-9]{64}$/u.test(password) ||
        [...rendered.matchAll(/^[ 	]*(?:export[ 	]+)?ACTUAL_SERVER_PASSWORD[ 	]*=/gmu)].length !== 1 ||
        [...rendered.matchAll(/^ACTUAL_SERVER_PASSWORD=$/gmu)].length !== 1) throw new Error('The hardened password template is invalid.');
    rendered = rendered.replace(/^ACTUAL_SERVER_PASSWORD=$/mu, 'ACTUAL_SERVER_PASSWORD=' + password);
  }
  assertApprovedEnvironment(parseApprovedEnvironmentFile(rendered), root, runtime);
  return rendered;
}

async function readTemplate(root: string, runtime: ValidatedActualRuntime, password?: string): Promise<string> {
  const path = join(root, '.env.example');
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(path) !== path) throw new Error('The environment template is unsafe.');
  return renderHardenedEnvironment(await readFile(path, 'utf8'), root, runtime, password);
}

async function inspectFreshPreparation(root: string, runtime: ValidatedActualRuntime, deps: SetupDependencies): Promise<'new' | 'resume'> {
  const local = join(root, '.local');
  const paths = hardenedPaths(root);
  if (!await exists(local)) return 'new';
  await requirePrivateDirectory(local);
  const localEntries = await readdir(local);
  if (localEntries.length === 0) return 'new';
  if (localEntries.length !== 1 || localEntries[0] !== 'hardened') {
    throw new Error('A previous local installation was found without its configuration. Preserve .local and recover the original environment instead.');
  }
  await requirePrivateDirectory(paths.hardenedRoot);
  const entries = (await readdir(paths.hardenedRoot)).sort();
  if (JSON.stringify(entries) !== JSON.stringify(expectedPreparedEntries)) {
    throw new Error('An unverified or incomplete hardened installation was found. Preserve its data and configuration.');
  }
  await deps.assertPrepared(root, runtime);
  for (const path of [paths.dataDirectory, paths.legacyData, paths.appState, paths.backupDirectory]) {
    await requireEmpty(path);
  }
  return 'resume';
}

async function createFreshLayout(root: string, runtime: ValidatedActualRuntime): Promise<void> {
  const local = join(root, '.local');
  const paths = hardenedPaths(root);
  if (!await exists(local)) await mkdir(local, { mode: 0o700 });
  await requireEmpty(local);
  await mkdir(paths.hardenedRoot, { mode: 0o700 });
  for (const path of [paths.dataDirectory, paths.legacyData, paths.appState, paths.backupDirectory]) {
    await mkdir(path, { mode: 0o700 });
  }
  await createPrivateFile(join(paths.hardenedRoot, '.prepared-runtime.json'), JSON.stringify(enrollment(runtime), null, 2) + '\n');
}

async function preservePreparedInstallation(root: string, deps: SetupDependencies): Promise<'preserved'> {
  const config = await deps.readConfig(root);
  await deps.assertPrepared(root, config.runtime);
  await deps.assertPaths(root, config);
  await deps.assertData(config.dataDirectory, true);
  await deps.inspect(root, config.runtime, config.dataDirectory);
  await deps.pull(root, config.runtime);
  await deps.assertRuntime(root, config.dataDirectory);
  return 'preserved';
}

export async function prepareHardenedSetup(root: string, deps: SetupDependencies = defaults, initializeFresh = false): Promise<'prepared' | 'preserved'> {
  const runtime = await deps.resolveRuntime(root);
  const envFile = join(root, '.env');
  if (await exists(envFile)) {
    if (initializeFresh) throw new Error('Ya existe una configuración privada. No se creará otra ni se cambiará la contraseña.');
    // Existing installation must share the runtime lock; the fresh-layout
    // branch cannot acquire it before the private root exists.
    await deps.readConfig(root);
    return withActualRuntimeLock(root, () => preservePreparedInstallation(root, deps));
  }
  const initial = await inspectFreshPreparation(root, runtime, deps);
  if (initializeFresh && (initial !== 'new' || process.env.ACTUAL_SERVER_PASSWORD !== undefined)) {
    throw new Error('La inicialización requiere una instalación nueva sin contraseña exportada. Conserva los archivos existentes.');
  }
  const password = initializeFresh ? randomBytes(32).toString('hex') : undefined;
  const rendered = await readTemplate(root, runtime, password);
  if (await deps.existing(root) !== null) {
    throw new Error('An existing Actual container was found. Preserve its configuration, data and backups; a fresh installation will not be created.');
  }
  await deps.pull(root, runtime);
  if (await exists(envFile) || await deps.existing(root) !== null ||
      await inspectFreshPreparation(root, runtime, deps) !== initial) {
    throw new Error('The installation state changed during preparation. Existing files will not be overwritten.');
  }
  if (initial === 'new') await createFreshLayout(root, runtime);
  // A durable marker precedes .env: an interrupted explicit preparation must
  // never masquerade as an ordinary preconfigured installation.
  if (password !== undefined) await createFreshPreparationRecord(root, runtime, password);
  await createPrivateFile(envFile, rendered);
  if (password !== undefined) {
    const directory = await open(root, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  }
  await deps.assertRuntime(root, hardenedPaths(root).dataDirectory);
  return 'prepared';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  const initializeFresh = args.length === 1 && args[0] === '--prepare-fresh-initialization';
  try {
    if (args.length !== 0 && !initializeFresh) throw new Error('Opción de preparación no válida.');
    const result = await prepareHardenedSetup(root, defaults, initializeFresh);
    process.stdout.write(result === 'prepared'
      ? (initializeFresh ? 'Nueva configuración privada preparada. Continúa con el comando de inicialización. No se han iniciado servicios.\n' : 'Configuración privada preparada con la imagen endurecida aprobada. No se han iniciado servicios.\n')
      : 'Se ha conservado tu configuración endurecida existente. No se han iniciado servicios.\n');
  } catch (error) {
    process.stderr.write((initializeFresh ? 'No se pudo preparar una instalación nueva. Conserva .env, .local y tus copias; no se ha restablecido Actual.' : error instanceof Error ? error.message : 'No se pudo preparar Actual endurecida.') + '\n');
    process.exitCode = 1;
  }
}
