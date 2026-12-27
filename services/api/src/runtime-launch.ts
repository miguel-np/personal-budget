import { readBackupInventory, type BackupInventoryReader } from './backup-inventory.js';
import { lstat, opendir, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseEnv } from 'node:util';
import {assertRestoredPolicyStartupAuthority} from './restored-sdk-admission-authority.js';
import { assertRestoredSdkStartupScope } from './restored-sdk-startup-authority.js';
import { assertFreshInitializationState, readPrivateFreshFile } from './fresh-initialization-state.js';

async function assertNoUnconfirmedRestore(root: string): Promise<void> {
  const absent = await lstat(join(root, '.local', 'hardened', '.full-restore-journal')).then(
    () => false,
    (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT',
  );
  const unresolved=()=>Error('Hay una restauración sin confirmar. Conserva los archivos y no inicies la API hasta verificar el estado.');
  if (!absent) throw unresolved();
  const directory=await opendir(join(root,'.local','hardened'),{bufferSize:1});
  try {
    for(let count=0;count<=10_000;count++){
      const entry=await directory.read();
      if(!entry)return;
      if(entry.name==='.full-restore-journal'||entry.name.startsWith('.full-restore-preserved-')||
         /^\.full-restore-review-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(entry.name))throw unresolved();
    }
    throw unresolved();
  }finally{await directory.close();}
}

async function assertNoRestoredPolicyWithoutReceipt(root:string):Promise<void>{
  const hard=join(root,'.local','hardened');
  for(const path of [join(hard,'actual-api','.personal-budget-restored-sdk-cache.json'),join(hard,'actual-api','sdk-cache-v1'),join(hard,'.full-restore-history')]){
    const absent=await lstat(path).then(()=>false,(error:unknown)=>(error as NodeJS.ErrnoException)?.code==='ENOENT');
    if(!absent)throw Error('Use the verified owned launcher for a restored SDK cache. Preserve all roots.');
  }
}
async function approvedEnvironment(env: NodeJS.ProcessEnv, repositoryRoot: string): Promise<NodeJS.ProcessEnv> {
  const expected = {
    ACTUAL_SERVER_URL: 'http://127.0.0.1:5006',
    ACTUAL_SERVER_DATA_DIR: './.local/hardened/actual-server-data',
    ACTUAL_DATA_DIR: './.local/hardened/actual-api',
    APP_STATE_DIR: './.local/hardened/app-state',
    APP_HOST: '127.0.0.1',
    APP_PORT: '3000',
  };
  if (Object.entries(expected).some(([name, value]) => env[name] !== value) ||
      !['linux/amd64', 'linux/arm64'].includes(env.ACTUAL_RUNTIME_PLATFORM ?? '') ||
      !/^[1-9]\d*:[1-9]\d*$/u.test(env.ACTUAL_RUNTIME_USER ?? '') ||
      Object.keys(env).some((name) => env[name] !== undefined && /^(ACTUAL_IMAGE$|DOCKER_|COMPOSE_|ACTUAL_CANDIDATE_)/u.test(name))) {
    throw new Error('Use the approved local launcher and preserve existing configuration and data.');
  }
  const enrolled = await assertApprovedEnrollment(repositoryRoot, env);
  await assertFreshInitializationState(repositoryRoot, () => enrolled, async () => {
    if (env.ACTUAL_SERVER_PASSWORD === undefined) return undefined;
    const source = await readPrivateFreshFile(join(repositoryRoot, '.env'));
    return source === null ? undefined : parseEnv(source).ACTUAL_SERVER_PASSWORD;
  }, env.ACTUAL_SERVER_PASSWORD);
  return env;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid approved runtime identity.');
  return value as Record<string, unknown>;
}

async function regularFile(path: string, privateFile: boolean): Promise<string> {
  const info = await lstat(path);
  const uid = process.getuid?.();
  if (!info.isFile() || info.isSymbolicLink() || await realpath(path) !== path || info.size > 64 * 1024 ||
      (uid !== undefined && ((info.mode & 0o022) !== 0 || (privateFile && (info.uid !== uid || (info.mode & 0o077) !== 0))))) {
    throw new Error('Approved runtime metadata is not a regular protected file.');
  }
  return readFile(path, 'utf8');
}

async function assertApprovedEnrollment(root: string, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  const local = join(root, '.local');
  const hardened = join(local, 'hardened');
  const data = join(hardened, 'actual-server-data');
  try {
    await assertPrivateDirectory(local);
    await assertPrivateDirectory(hardened);
    await assertPrivateDirectory(data);
    const policy = record(JSON.parse(await regularFile(join(root, 'infrastructure/actual/approved-runtime.json'), false)) as unknown);
    const enrolled = record(JSON.parse(await regularFile(join(hardened, '.prepared-runtime.json'), true)) as unknown);
    const platform = env.ACTUAL_RUNTIME_PLATFORM!;
    const selected = record(record(policy.platforms)[platform]);
    if (policy.schemaVersion !== 1 || policy.actualVersion !== '26.12.0' ||
        typeof policy.reference !== 'string' || !/^ghcr\.io\/miguel-np\/personal-budget-actual@sha256:[0-9a-f]{64}$/u.test(policy.reference) ||
        typeof policy.sourceCommit !== 'string' || !/^[0-9a-f]{40}$/u.test(policy.sourceCommit) ||
        typeof selected.imageId !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(selected.imageId) ||
        enrolled.schemaVersion !== 1 || enrolled.reference !== policy.reference || enrolled.sourceCommit !== policy.sourceCommit ||
        enrolled.imageId !== selected.imageId || enrolled.platform !== platform || enrolled.user !== env.ACTUAL_RUNTIME_USER ||
        await regularFile(join(data, '.personal-budget-hardened-runtime'), false) !== 'personal-budget-actual:26.12.0-hardened\n') {
      throw new Error('Runtime identity differs.');
    }
    return enrolled;
  } catch {
    throw new Error('No matching approved hardened runtime enrollment was verified. Preserve existing configuration and data.');
  }
}

async function assertPrivateDirectory(path: string): Promise<void> {
  const info = await lstat(path);
  const uid = process.getuid?.();
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path ||
      (uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0))) {
    throw new Error('Isolated API state must use private real fixture directories.');
  }
}

async function isolatedEnvironment(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  const root = env.PERSONAL_BUDGET_ISOLATED_ROOT;
  if (env.NODE_ENV !== 'test' || !root || dirname(root) !== await realpath(tmpdir()) ||
      !/^personal-budget-runtime-lifecycle-[A-Za-z0-9]+$/u.test(basename(root)) ||
      env.ACTUAL_DATA_DIR !== join(root, 'cache') || env.APP_STATE_DIR !== join(root, 'state') ||
      env.ACTUAL_SERVER_URL !== 'http://127.0.0.1:9' || env.APP_HOST !== '127.0.0.1' || env.APP_PORT !== '3000') {
    throw new Error('Isolated API mode is restricted to disposable disconnected lifecycle fixtures.');
  }
  await assertPrivateDirectory(root);
  await assertPrivateDirectory(join(root, 'cache'));
  await assertPrivateDirectory(join(root, 'state'));
  return {
    NODE_ENV: 'test', APP_HOST: '127.0.0.1', APP_PORT: '3000',
    ACTUAL_SERVER_URL: 'http://127.0.0.1:9', ACTUAL_BUDGET_ID: '', ACTUAL_SERVER_PASSWORD: '',
    ACTUAL_DATA_DIR: join(root, 'cache'), APP_STATE_DIR: join(root, 'state'), AI_ENABLED: 'false', WEB_SEARCH_ENABLED: 'false',
  };
}

export async function resolveRuntimeLaunchEnvironment(env: NodeJS.ProcessEnv, repositoryRoot: string): Promise<NodeJS.ProcessEnv> {
  if (env.PERSONAL_BUDGET_RUNTIME_MODE === 'approved') {const result=await approvedEnvironment(env, repositoryRoot);await assertNoUnconfirmedRestore(repositoryRoot);await assertNoRestoredPolicyWithoutReceipt(repositoryRoot);return result;}
  if (env.PERSONAL_BUDGET_RUNTIME_MODE === 'isolated') return isolatedEnvironment(env);
  throw new Error('Start the API through the approved local or development launcher.');
}

/** Only a successfully resolved approved launcher can inject the fixed-root capability. */
export async function resolveRuntimeLaunch(env: NodeJS.ProcessEnv, repositoryRoot: string): Promise<{
  environment: NodeJS.ProcessEnv; backupInventory?: BackupInventoryReader; restoredCachePolicy?:true;
}> {
  const environment = await resolveRuntimeLaunchEnvironment(env, repositoryRoot);
  return {
    environment,
    ...(environment.PERSONAL_BUDGET_RUNTIME_MODE === 'approved' ? { backupInventory: () => readBackupInventory(repositoryRoot) } : {}),
  };
}

/** Separate fixed inherited child permit only; ordinary launch stays fenced. */
export async function resolveRestoredRuntimeLaunch(env:NodeJS.ProcessEnv,repositoryRoot:string,permit:unknown){
  if(env.PERSONAL_BUDGET_RUNTIME_MODE!=='approved')throw Error('Restored runtime unavailable.');
  await assertRestoredSdkStartupScope(repositoryRoot,permit);const environment=await approvedEnvironment(env,repositoryRoot);await assertRestoredSdkStartupScope(repositoryRoot,permit);
  return {environment,backupInventory:()=>readBackupInventory(repositoryRoot)};
}

/** Later ordinary owned startup of verified retired split cache; no fallback. */
export async function resolveRestoredPolicyRuntimeLaunch(env:NodeJS.ProcessEnv,repositoryRoot:string,permit:unknown){
  if(env.PERSONAL_BUDGET_RUNTIME_MODE!=='approved')throw Error('Restored policy startup unavailable.');
  await assertRestoredPolicyStartupAuthority(repositoryRoot,permit);const environment=await approvedEnvironment(env,repositoryRoot);await assertNoUnconfirmedRestore(repositoryRoot);await assertRestoredPolicyStartupAuthority(repositoryRoot,permit);
  return {environment,backupInventory:()=>readBackupInventory(repositoryRoot),restoredCachePolicy:true as const};
}
