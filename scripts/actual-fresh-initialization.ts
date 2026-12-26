import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { enrollment, hardenedPaths, type ApprovedLocalConfig, type ValidatedActualRuntime } from './actual-runtime-preflight.js';

import {
  preparedName, attemptName, completedName, recordSchema, phaseSchema, privateOwned,
  readPrivateFreshFile, freshMarkerPath, readFreshRecord, assertFreshMarkerRuntime,
  assertFreshInitializationState, type FreshPrepared,
} from '../services/api/src/fresh-initialization-state.js';

const digest = (secret: string) => createHash('sha256').update(secret).digest('hex');
export interface FreshAdmission { readonly id: string; readonly password: string }

async function privateDirectory(path: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || !privateOwned(info) || await realpath(path) !== path) {
    throw new Error('El directorio de instalación no es privado. Conserva los archivos.');
  }
}
async function writeRecord(path: string, value: unknown): Promise<void> {
  // Exclusive file creation makes a torn or interrupted record fail closed.
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile(JSON.stringify(value) + '\n'); await file.sync(); }
  finally { await file.close(); }
  const parent = await open(dirname(path), 'r');
  try { await parent.sync(); } finally { await parent.close(); }
}
export async function createFreshPreparationRecord(root: string, runtime: ValidatedActualRuntime, password: string): Promise<FreshPrepared> {
  if (!/^[a-f0-9]{64}$/u.test(password)) throw new Error('La contraseña generada para la instalación no es válida.');
  const record: FreshPrepared = { version: 1, id: randomUUID(), runtime: enrollment(runtime), passwordHash: digest(password) };
  await writeRecord(freshMarkerPath(root, preparedName), record);
  return record;
}

async function verifiedPassword(root: string, config: ApprovedLocalConfig, prepared: FreshPrepared, env: NodeJS.ProcessEnv): Promise<string> {
  assertFreshMarkerRuntime(enrollment(config.runtime), prepared);
  const password = config.values.ACTUAL_SERVER_PASSWORD ?? '';
  const envFile = await readPrivateFreshFile(join(root, '.env'));
  const assignments = envFile?.match(/^[ \t]*(?:export[ \t]+)?ACTUAL_SERVER_PASSWORD[ \t]*=/gmu) ?? [];
  if (!/^[a-f0-9]{64}$/u.test(password) || digest(password) !== prepared.passwordHash || assignments.length !== 1 ||
      !envFile?.split(/\r?\n/u).includes('ACTUAL_SERVER_PASSWORD=' + password) ||
      (env.ACTUAL_SERVER_PASSWORD !== undefined && env.ACTUAL_SERVER_PASSWORD !== password)) {
    throw new Error('No coincide la credencial privada preparada. Conserva .env y no restablezcas Actual.');
  }
  return password;
}

export async function assertFreshInitializationComplete(root: string, config: ApprovedLocalConfig, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await assertFreshInitializationState(root, () => enrollment(config.runtime),
    async () => config.values.ACTUAL_SERVER_PASSWORD, env.ACTUAL_SERVER_PASSWORD);
}

export async function verifyFreshInitializationAdmission(root: string, config: ApprovedLocalConfig, env: NodeJS.ProcessEnv = process.env): Promise<FreshAdmission> {
  if (env.DEBUG || env.NODE_DEBUG || env.NODE_DEBUG_NATIVE) throw new Error('Desactiva el registro de depuración antes de la primera inicialización.');
  const paths = hardenedPaths(root);
  await privateDirectory(join(root, '.local'));
  await privateDirectory(paths.hardenedRoot);
  if (JSON.stringify(await readdir(join(root, '.local'))) !== '["hardened"]') throw new Error('Hay otros datos locales. No se iniciará una instalación nueva.');
  const expected = ['.prepared-runtime.json', '.runtime-operation.lock', preparedName, 'actual-api', 'actual-server-data', 'app-state', 'backups'].sort();
  if (JSON.stringify((await readdir(paths.hardenedRoot)).sort()) !== JSON.stringify(expected)) {
    throw new Error('La instalación no está vacía o ya se intentó inicializar. Conserva archivos y datos.');
  }
  for (const directory of [paths.dataDirectory, paths.legacyData, paths.appState, paths.backupDirectory]) {
    await privateDirectory(directory);
    if ((await readdir(directory)).length !== 0) throw new Error('La instalación contiene datos anteriores. No se iniciará otra.');
  }
  const prepared = await readFreshRecord(root, preparedName, recordSchema);
  if (!prepared) throw new Error('No hay una preparación nueva verificada.');
  return { id: prepared.id, password: await verifiedPassword(root, config, prepared, env) };
}
export async function recordFreshAttempt(root: string, admission: FreshAdmission): Promise<void> {
  await writeRecord(freshMarkerPath(root, attemptName), { version: 1, id: admission.id });
}
export async function recordFreshCompletion(root: string, admission: FreshAdmission): Promise<void> {
  const attempt = await readFreshRecord(root, attemptName, phaseSchema);
  if (attempt?.id !== admission.id) throw new Error('No se puede verificar el intento de inicialización.');
  await writeRecord(freshMarkerPath(root, completedName), { version: 1, id: admission.id });
}

export async function assertFreshAttemptCredential(root: string, config: ApprovedLocalConfig, admission: FreshAdmission, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const prepared = await readFreshRecord(root, preparedName, recordSchema);
  const attempt = await readFreshRecord(root, attemptName, phaseSchema);
  if (!prepared || prepared.id !== admission.id || attempt?.id !== admission.id ||
      await verifiedPassword(root, config, prepared, env) !== admission.password) {
    throw new Error('Cambió la configuración durante el arranque. No se inicializará Actual.');
  }
}
