import { execFileSync } from 'node:child_process';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertApprovedRuntime, assertRuntimeContainer, assertSyntheticBackupPathShape,
  assertSyntheticBackupPaths, assertSyntheticRuntimeEnvironment,
} from './hardened-candidate-actual-runtime-preflight.js';
import { assertApprovedRuntime as assertPublishedRuntime, assertRuntimeContainer as assertPublishedContainer, readApprovedLocalConfig } from './actual-runtime-preflight.js';
import { assertHardenedDataDirectory } from './hardened-candidate-actual-runtime-provenance.js';

export function assertAcceptancePathShape(env: NodeJS.ProcessEnv, root: string): string {
  const temp = env.RUNNER_TEMP;
  const fixture = env.ACTUAL_ACCEPTANCE_DIR;
  if (!temp || !isAbsolute(temp) || !fixture || !isAbsolute(fixture) ||
      basename(fixture) !== 'acceptance' || dirname(dirname(fixture)) !== temp ||
      !/^actual-candidate-state\.[A-Za-z0-9]+$/u.test(basename(dirname(fixture))) ||
      (env.ACTUAL_API_PACKAGE_DIR !== undefined && env.ACTUAL_API_PACKAGE_DIR !== root)) {
    throw new Error('Actual acceptance requires a disposable runner fixture and the pinned workspace SDK.');
  }
  return fixture;
}

async function assertOwnedRealPath(path: string, directory: boolean): Promise<void> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile()) ||
      info.uid !== process.getuid?.() || await realpath(path) !== path) {
    throw new Error('Synthetic acceptance path is not a real runner-owned file or directory.');
  }
}

async function assertNoEnvironmentFile(root: string): Promise<void> {
  const exists = await lstat(join(root, '.env')).then(() => true, (error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  });
  if (exists) throw new Error('Synthetic acceptance refuses a checkout with a local environment file.');
}

async function resolveWorkspaceSdk(root: string): Promise<string> {
  const sdk = join(root, 'node_modules', '@actual-app', 'api');
  await assertOwnedRealPath(sdk, true);
  await assertOwnedRealPath(join(sdk, 'package.json'), false);
  const metadata = JSON.parse(await readFile(join(sdk, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown };
  if (metadata.name !== '@actual-app/api' || metadata.version !== '26.12.0') {
    throw new Error('Synthetic acceptance requires the pinned Actual SDK 26.12.0.');
  }
  const workspaceRequire = createRequire(join(root, '__hardened_candidate_sdk_loader.cjs'));
  const entry = await realpath(workspaceRequire.resolve('@actual-app/api'));
  if (!entry.startsWith(sdk + sep)) throw new Error('Synthetic acceptance SDK entry is outside the pinned package.');
  await assertOwnedRealPath(entry, false);
  return pathToFileURL(entry).href;
}

export async function assertAcceptanceDirectory(env: NodeJS.ProcessEnv, root: string): Promise<string> {
  const directory = assertAcceptancePathShape(env, root);
  await assertOwnedRealPath(env.RUNNER_TEMP!, true);
  await assertOwnedRealPath(dirname(directory), true);
  await assertOwnedRealPath(directory, true);
  const relativePath = relative(env.RUNNER_TEMP!, directory);
  if (!/^actual-candidate-state\.[A-Za-z0-9]+\/acceptance$/u.test(relativePath)) {
    throw new Error('Actual acceptance fixture is outside the disposable runner.');
  }
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isFile()) throw new Error('Unexpected synthetic acceptance fixture entry.');
    await assertOwnedRealPath(join(directory, entry.name), entry.isDirectory());
  }
  return directory;
}

interface AcceptanceFixturePaths {
  readonly legacyData: string;
  readonly appState: string;
  readonly backupDirectory: string;
  readonly keyFile: string;
}

interface AcceptanceFixture {
  readonly directory: string;
  readonly sdkUrl: string;
  readonly dataDirectory: string;
  readonly paths: AcceptanceFixturePaths;
  readonly mode: 'candidate' | 'published';
}

export async function assertPublishedAcceptanceRoot(root: string): Promise<void> {
  const env = process.env;
  const temp = env.RUNNER_TEMP;
  if (env.CI !== 'true' || env.GITHUB_ACTIONS !== 'true' || env.NODE_ENV !== 'test' ||
      env.PB_PUBLISHED_ACCEPTANCE !== '1' || !temp || !isAbsolute(temp) ||
      dirname(root) !== temp || !/^pb-approved\.[A-Za-z0-9]+$/u.test(basename(root)) ||
      env.ACTUAL_SERVER_PASSWORD !== 'ci-only-password-for-synthetic-acceptance' ||
      !/^[0-9a-f]{40}$/u.test(env.GITHUB_SHA ?? '') ||
      env.ACTUAL_API_PACKAGE_DIR !== undefined || env.ACTUAL_ACCEPTANCE_DIR !== undefined) {
    throw new Error('Published acceptance requires the disposable owned runner worktree.');
  }
  await assertOwnedRealPath(temp, true);
  await assertOwnedRealPath(root, true);
  if ((await lstat(root)).mode & 0o077) throw new Error('Published acceptance requires a private worktree.');
  if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() !== env.GITHUB_SHA) {
    throw new Error('Published acceptance worktree source differs from the workflow commit.');
  }
}

async function assertPublishedAcceptanceFixture(root: string): Promise<AcceptanceFixture> {
  await assertPublishedAcceptanceRoot(root);
  const local = await readApprovedLocalConfig(root);
  const directory = join(root, '.acceptance');
  await assertOwnedRealPath(directory, true);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isFile()) throw new Error('Unexpected published acceptance fixture entry.');
    await assertOwnedRealPath(join(directory, entry.name), entry.isDirectory());
  }
  const runtime = await assertPublishedRuntime(root, local.dataDirectory);
  await assertPublishedContainer(root, runtime, local.dataDirectory, 'running');
  await assertHardenedDataDirectory(local.dataDirectory, false);
  return { directory, sdkUrl: await resolveWorkspaceSdk(root), dataDirectory: local.dataDirectory, paths: local, mode: 'published' };
}

export async function assertHardenedAcceptanceFixture(root: string): Promise<AcceptanceFixture> {
  if (process.env.PB_PUBLISHED_ACCEPTANCE === '1') return assertPublishedAcceptanceFixture(root);
  const env = process.env;
  const data = env.ACTUAL_SERVER_DATA_DIR ?? '';
  assertSyntheticRuntimeEnvironment(env, root, data);
  const paths = {
    legacyData: env.ACTUAL_DATA_DIR ?? '', appState: env.APP_STATE_DIR ?? '',
    backupDirectory: env.BACKUP_DIR ?? '', keyFile: env.BACKUP_ENCRYPTION_KEY_FILE ?? '',
  };
  assertSyntheticBackupPathShape(env, paths);
  const directory = assertAcceptancePathShape(env, root);
  await assertNoEnvironmentFile(root);
  await assertAcceptanceDirectory(env, root);
  await assertSyntheticBackupPaths(paths);
  const runtime = await assertApprovedRuntime(root, data);
  await assertRuntimeContainer(root, runtime, data, 'running');
  await assertHardenedDataDirectory(data, false);
  return { directory, sdkUrl: await resolveWorkspaceSdk(root), dataDirectory: data, paths, mode: 'candidate' };
}
