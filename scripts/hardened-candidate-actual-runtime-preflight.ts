import { execFile } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { assertSyntheticComposeSource } from './verify-hardened-compose-source.mjs';
import { HARDENED_IMAGE, hasExpectedHardenedProcess, parseHardenedIdentity, parseInspectedHardenedImage } from './hardened-candidate-actual-runtime-provenance.js';
import type { HardenedRuntimeIdentity } from './hardened-candidate-actual-runtime-provenance.js';

const exec = promisify(execFile);
const CANDIDATE_CONTAINER = 'personal-budget-actual-candidate';
const CANDIDATE_PROJECT = 'personal-budget-actual-candidate-ci';

export interface ValidatedActualRuntime {
  readonly identity: HardenedRuntimeIdentity;
  readonly image: string;
  readonly user: string;
  readonly containerName: string;
  readonly synthetic: boolean;
}

interface ComposeService {
  readonly image?: string;
  readonly platform?: string;
  readonly build?: unknown;
  readonly command?: unknown;
  readonly entrypoint?: unknown;
  readonly pull_policy?: string;
  readonly container_name?: string;
  readonly user?: string;
  readonly read_only?: boolean;
  readonly cap_drop?: readonly string[];
  readonly ports?: readonly { readonly target?: number; readonly published?: string | number; readonly host_ip?: string; readonly protocol?: string }[];
  readonly volumes?: readonly { readonly type?: string; readonly source?: string; readonly target?: string; readonly bind?: unknown }[];
}
type DockerCommand = (args: string[]) => Promise<string>;

export function assertNoDockerComposeOverrides(env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(env)) {
    if (env[key] !== undefined && /^(?:DOCKER_|COMPOSE_)/.test(key) &&
        key !== 'COMPOSE_FILE' && key !== 'COMPOSE_PROJECT_NAME') {
      throw new Error('Unexpected Docker or Compose environment override. Use the isolated candidate configuration.');
    }
  }
}

export function assertLocalDockerContext(active: string, endpoint: string): void {
  if (active.trim() !== 'default' || endpoint.trim() !== 'unix:///var/run/docker.sock') {
    throw new Error('The hardened candidate requires the default local Docker socket; no other daemon is allowed.');
  }
}

export function buildCandidateDockerArguments(root: string, args: string[]): string[] {
  if (args[0] === 'compose') {
    return ['--context', 'default', 'compose', '--file', join(root, 'infrastructure/actual/compose.synthetic.yaml'),
      '--project-name', CANDIDATE_PROJECT, ...args.slice(1)];
  }
  return ['--context', 'default', ...args];
}

export async function runCandidateDocker(root: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  assertCandidateCliEnvironment(root);
  if (args[0] === 'compose') await assertSyntheticComposeSource(root);
  const options = { cwd: root, encoding: 'utf8' as const, maxBuffer: 2 * 1024 * 1024 };
  const active = await exec('docker', ['context', 'show'], options);
  // Context inspection reads CLI metadata, not the daemon. Never contact an unexpected endpoint.
  const endpoint = await exec('docker', ['--context', 'default', 'context', 'inspect', 'default',
    '--format', '{{(index .Endpoints "docker").Host}}'], options);
  assertLocalDockerContext(active.stdout, endpoint.stdout);
  return exec('docker', buildCandidateDockerArguments(root, args), options);
}

function dockerCommand(root: string): DockerCommand {
  return async (args) => (await runCandidateDocker(root, args)).stdout;
}

export function assertSyntheticRuntimeEnvironment(
  env: NodeJS.ProcessEnv,
  root: string,
  directory: string,
): ValidatedActualRuntime {
  assertNoDockerComposeOverrides(env);
  const user = env.ACTUAL_CANDIDATE_USER;
  if (env.CI !== 'true' || env.GITHUB_ACTIONS !== 'true' || env.NODE_ENV !== 'test' ||
      env.GITHUB_WORKSPACE !== root ||
      env.COMPOSE_FILE !== join(root, 'infrastructure/actual/compose.synthetic.yaml') ||
      env.COMPOSE_PROJECT_NAME !== CANDIDATE_PROJECT || env.ACTUAL_IMAGE !== HARDENED_IMAGE ||
      env.ACTUAL_SERVER_URL !== 'http://127.0.0.1:5006' || env.ACTUAL_CANDIDATE_DATA_DIR !== directory || env.ACTUAL_SERVER_DATA_DIR !== directory ||
      !env.RUNNER_TEMP || !isAbsolute(env.RUNNER_TEMP) || !user || !/^[1-9]\d*:[1-9]\d*$/.test(user)) {
    throw new Error('Actual backup and full restore require an approved hardened runtime. No production artifact has been approved in this candidate.');
  }
  const identity = parseHardenedIdentity({
    variant: 'hardened', version: '26.12.0', imageId: env.ACTUAL_CANDIDATE_SCANNED_ID,
    platform: 'linux/' + env.ACTUAL_CANDIDATE_ARCHITECTURE,
  });
  const rel = relative(env.RUNNER_TEMP, directory);
  if (isAbsolute(rel) || rel.includes(sep) || !/^actual-candidate\.[A-Za-z0-9]+$/.test(rel)) {
    throw new Error('Synthetic Actual data must be in its disposable runner directory.');
  }
  return { identity, image: HARDENED_IMAGE, user, containerName: CANDIDATE_CONTAINER, synthetic: true };
}

export function assertCandidateCliEnvironment(root: string, env: NodeJS.ProcessEnv = process.env): void {
  // Before any filesystem lookup, require the exact isolated CI runtime contract.
  assertSyntheticRuntimeEnvironment(env, root, env.ACTUAL_SERVER_DATA_DIR ?? '');
  try {
    lstatSync(join(root, '.env'));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('The hardened candidate CLI requires a checkout without a local .env file.');
}

export interface SyntheticBackupPaths {
  readonly legacyData: string;
  readonly appState: string;
  readonly backupDirectory: string;
  readonly keyFile: string;
}

export function assertSyntheticBackupPathShape(env: NodeJS.ProcessEnv, paths: SyntheticBackupPaths): void {
  const temp = env.RUNNER_TEMP;
  if (!temp || !isAbsolute(temp) ||
      env.ACTUAL_DATA_DIR !== paths.legacyData || env.APP_STATE_DIR !== paths.appState ||
      env.BACKUP_DIR !== paths.backupDirectory || env.BACKUP_ENCRYPTION_KEY_FILE !== paths.keyFile) {
    throw new Error('Synthetic backup paths must be configured explicitly.');
  }
  for (const [path, leaf] of [
    [paths.legacyData, 'legacy'], [paths.appState, 'state'],
    [paths.backupDirectory, 'backups'], [paths.keyFile, 'backup-key.bin'],
  ] as const) {
    const parent = dirname(path);
    if (dirname(parent) !== temp || !/^actual-candidate-state\.[A-Za-z0-9]+$/.test(basename(parent)) || basename(path) !== leaf) {
      throw new Error('Synthetic backup paths must belong to disposable runner state directories.');
    }
  }
  if (dirname(paths.legacyData) !== dirname(paths.appState) || dirname(paths.backupDirectory) !== dirname(paths.keyFile)) {
    throw new Error('Synthetic state and backup key ownership paths do not match.');
  }
}

async function assertOwnedPath(path: string, directory: boolean, missingAllowed: boolean): Promise<void> {
  const info = await lstat(path).catch((error: unknown) => {
    if (missingAllowed && error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (info === null) return;
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile()) ||
      typeof process.getuid !== 'function' || info.uid !== process.getuid() || await realpath(path) !== path) {
    throw new Error('Synthetic Actual fixture path is not a runner-owned regular directory or file.');
  }
}

export async function assertSyntheticBackupPaths(paths: SyntheticBackupPaths): Promise<void> {
  assertSyntheticBackupPathShape(process.env, paths);
  await assertOwnedPath(dirname(paths.legacyData), true, false);
  await assertOwnedPath(dirname(paths.backupDirectory), true, false);
  await assertOwnedPath(paths.legacyData, true, true);
  await assertOwnedPath(paths.appState, true, true);
  await assertOwnedPath(paths.backupDirectory, true, true);
  await assertOwnedPath(paths.keyFile, false, true);
}

export async function assertSyntheticArchivePath(archive: string, backupDirectory: string): Promise<void> {
  if (dirname(archive) !== backupDirectory || !basename(archive).endsWith('.tar.gz.enc')) {
    throw new Error('Synthetic restore accepts only an archive in its disposable backup directory.');
  }
  await assertOwnedPath(archive, false, false);
  await assertOwnedPath(archive + '.sha256', false, false);
}

export function assertRuntimeComposeDocument(
  document: unknown,
  runtime: ValidatedActualRuntime,
  dataDirectory: string,
  sourceVerified = false,
): void {
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    throw new Error('Actual Compose configuration is invalid.');
  }
  const service = (document as { services?: { actual?: ComposeService } }).services?.actual;
  if (!service || service.image !== runtime.image || service.platform !== runtime.identity.platform || service.build !== undefined || hasProcessOverride(service) ||
      service.pull_policy !== 'never' || service.container_name !== runtime.containerName ||
      service.user !== runtime.user || service.read_only !== true ||
      service.cap_drop?.length !== 1 || service.cap_drop[0] !== 'ALL' || !hasExpectedDataMount(service, dataDirectory, sourceVerified) || !hasExpectedPort(service)) {
    throw new Error('Actual Compose configuration does not match the approved hardened image, user and isolated data mount.');
  }
}

function hasProcessOverride(service: ComposeService): boolean {
  return service.command != null || service.entrypoint != null;
}

function hasExpectedBindPolicy(bind: unknown, sourceVerified: boolean): boolean {
  // Compose may omit an explicit false from normalized JSON. Accept omission only with verified source.
  if (bind === undefined) return sourceVerified;
  if (typeof bind !== 'object' || bind === null || Array.isArray(bind)) return false;
  const record = bind as Record<string, unknown>;
  return Object.hasOwn(record, 'create_host_path') ? record.create_host_path === false : sourceVerified;
}

function hasExpectedDataMount(service: ComposeService, dataDirectory: string, sourceVerified: boolean): boolean {
  const volume = service.volumes?.[0];
  return service.volumes?.length === 1 && volume?.type === 'bind' &&
    volume.source === dataDirectory && volume.target === '/data' && hasExpectedBindPolicy(volume.bind, sourceVerified);
}

function hasExpectedPort(service: ComposeService): boolean {
  const port = service.ports?.[0];
  return service.ports?.length === 1 && port?.target === 5006 && String(port.published) === '5006' &&
    port.host_ip === '127.0.0.1' && port.protocol === 'tcp';
}

export async function assertApprovedRuntime(
  root: string,
  dataDirectory: string,
): Promise<ValidatedActualRuntime> {
  const runtime = assertSyntheticRuntimeEnvironment(process.env, root, dataDirectory);
  await assertOwnedPath(dataDirectory, true, false);
  const [runner, data] = await Promise.all([realpath(process.env.RUNNER_TEMP!), realpath(dataDirectory)]);
  if (data !== dataDirectory || resolve(runner, relative(process.env.RUNNER_TEMP!, dataDirectory)) !== data) {
    throw new Error('Synthetic Actual data directory is not the expected real path.');
  }
  await assertSyntheticComposeSource(root);
  const docker = dockerCommand(root);
  const config = await docker(['compose', 'config', '--format', 'json']);
  assertRuntimeComposeDocument(JSON.parse(config) as unknown, runtime, dataDirectory, true);
  const fields = await docker(['image', 'inspect', '--format', '{{.Id}}|{{.Os}}|{{.Architecture}}|{{index .Config.Labels "org.opencontainers.image.version"}}|{{.Config.User}}|{{json .Config.Entrypoint}}|{{json .Config.Cmd}}', runtime.image]);
  parseInspectedHardenedImage(fields, runtime.identity);
  return runtime;
}

export async function assertRuntimeContainer(
  root: string,
  runtime: ValidatedActualRuntime,
  dataDirectory: string,
  required: 'running' | 'stopped' | 'optional' | 'stopped-or-absent',
): Promise<void> {
  const docker = dockerCommand(root);
  const id = (await docker(['compose', 'ps', '--all', '--quiet', 'actual'])).trim();
  if ((required === 'optional' || required === 'stopped-or-absent') && id === '') return;
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Cannot identify the expected Actual container.');
  const fields = await docker(['container', 'inspect', '--format',
    '{{.Image}}|{{.State.Running}}|{{.Config.User}}|{{.Name}}|{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}}:{{.Source}}{{end}}{{end}}|{{.HostConfig.ReadonlyRootfs}}|{{json .HostConfig.CapDrop}}|{{json .HostConfig.CapAdd}}|{{json .HostConfig.SecurityOpt}}|{{json .Config.Entrypoint}}|{{json .Config.Cmd}}', id]);
  assertInspectedRuntimeContainer(fields, runtime, dataDirectory, required);
}

export function assertInspectedRuntimeContainer(
  fields: string,
  runtime: ValidatedActualRuntime,
  dataDirectory: string,
  required: 'running' | 'stopped' | 'optional' | 'stopped-or-absent',
): void {
  const values = fields.trim().split('|');
  const [image, running, user, name, mount, readOnly, capDrop, capAdd, securityOpt, entrypoint, command] = values;
  if (values.length !== 11 || image !== runtime.identity.imageId || user !== runtime.user ||
      name !== '/' + runtime.containerName || mount !== 'bind:' + dataDirectory ||
      !hasExpectedContainerHardening(readOnly, capDrop, capAdd, securityOpt) ||
      !hasExpectedHardenedProcess(entrypoint, command) || !['true', 'false'].includes(running ?? '') ||
      (required === 'running' && running !== 'true') || ((required === 'stopped' || required === 'stopped-or-absent') && running !== 'false')) {
    throw new Error('The exact Actual container image ID, state, user or data mount does not match the approved hardened runtime.');
  }
}

function hasExpectedContainerHardening(
  readOnly: string | undefined, capDrop: string | undefined, capAdd: string | undefined, securityOpt: string | undefined,
): boolean {
  return readOnly === 'true' && capDrop === '["ALL"]' && ['null', '[]'].includes(capAdd ?? '') &&
    ['["no-new-privileges:true"]', '["no-new-privileges"]'].includes(securityOpt ?? '');
}
