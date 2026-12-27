import {recordRestoreProofMetric} from './restore-proof-diagnostics.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { promisify, parseEnv } from 'node:util';
import { assertHardenedDataDirectory, parseHardenedIdentity } from './actual-runtime-provenance.js';
import type { HardenedRuntimeIdentity } from './actual-runtime-provenance.js';

const exec = promisify(execFile);
const digestPattern = /^sha256:[0-9a-f]{64}$/u;
const referencePattern = /^ghcr\.io\/miguel-np\/personal-budget-actual@sha256:[0-9a-f]{64}$/u;
const sourceRepository = 'https://github.com/miguel-np/personal-budget';
const project = 'personal-budget-hardened';
const entrypoint = ['/usr/local/bin/node', '/usr/local/lib/personal-budget/actual-entrypoint.mjs'];
const command = ['app.js'];
const legacyPaths = ['actual-server-data', 'actual-api', 'personal-budget-state', 'backups', 'backup-key.bin', 'update-state.json'];
const protectedEnvironment = new Set([
  'ACTUAL_IMAGE', 'ACTUAL_RUNTIME_PLATFORM', 'ACTUAL_RUNTIME_USER', 'ACTUAL_SERVER_DATA_DIR',
  'ACTUAL_DATA_DIR', 'APP_STATE_DIR', 'BACKUP_DIR', 'BACKUP_ENCRYPTION_KEY_FILE',
  'ACTUAL_SERVER_URL', 'APP_HOST', 'APP_PORT',
]);

export type ApprovedPlatform = 'linux/amd64' | 'linux/arm64';
interface PlatformPolicy { readonly manifestDigest: string; readonly imageId: string }
export interface ApprovedRuntimePolicy {
  readonly schemaVersion: 1;
  readonly actualVersion: '26.12.0';
  readonly sourceCommit: string;
  readonly reference: string;
  readonly composeSha256: string;
  readonly platforms: Partial<Record<ApprovedPlatform, PlatformPolicy>>;
}

export interface ValidatedActualRuntime {
  readonly identity: HardenedRuntimeIdentity;
  readonly image: string;
  readonly manifestDigest: string;
  readonly sourceCommit: string;
  readonly user: string;
  readonly containerName: 'personal-budget-actual';
  readonly synthetic: false;
}

export interface ApprovedBackupPaths {
  readonly legacyData: string;
  readonly appState: string;
  readonly backupDirectory: string;
  readonly keyFile: string;
}

export interface ApprovedLocalConfig extends ApprovedBackupPaths {
  readonly runtime: ValidatedActualRuntime;
  readonly dataDirectory: string;
  readonly values: Record<string, string>;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid approved Actual runtime policy or Docker metadata.');
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isPlatform(value: string): value is ApprovedPlatform {
  return value === 'linux/amd64' || value === 'linux/arm64';
}

export function parseApprovedRuntimePolicy(value: unknown): ApprovedRuntimePolicy {
  const policy = object(value);
  const reference = string(policy.reference);
  const sourceCommit = string(policy.sourceCommit);
  const composeSha256 = string(policy.composeSha256);
  if (policy.schemaVersion !== 1 || policy.actualVersion !== '26.12.0' ||
      !referencePattern.test(reference) || !/^[0-9a-f]{40}$/u.test(sourceCommit) || !/^[0-9a-f]{64}$/u.test(composeSha256)) {
    throw new Error('No approved immutable hardened Actual image has been configured.');
  }
  const platforms: Partial<Record<ApprovedPlatform, PlatformPolicy>> = {};
  const images = new Set<string>();
  const manifests = new Set<string>();
  for (const [platform, entry] of Object.entries(object(policy.platforms))) {
    const { manifestDigest, imageId } = object(entry);
    if (!isPlatform(platform) || !digestPattern.test(string(manifestDigest)) || !digestPattern.test(string(imageId)) ||
        images.has(string(imageId)) || manifests.has(string(manifestDigest))) {
      throw new Error('The approved Actual platform identities are missing or invalid.');
    }
    platforms[platform] = { manifestDigest: string(manifestDigest), imageId: string(imageId) };
    images.add(string(imageId));
    manifests.add(string(manifestDigest));
  }
  if (images.size === 0) throw new Error('No approved native Actual platform is available.');
  return { schemaVersion: 1, actualVersion: '26.12.0', sourceCommit, reference, composeSha256, platforms };
}

export function assertNoRuntimeEnvironmentOverrides(env: NodeJS.ProcessEnv): void {
  if (Object.keys(env).some((name) =>
    env[name] !== undefined && (protectedEnvironment.has(name) ||
      /^(DOCKER_|COMPOSE_|ACTUAL_CANDIDATE_)/u.test(name)))) {
    throw new Error('Unset exported Docker, Compose or Actual runtime overrides and use the local configuration.');
  }
}

export function nativePlatform(arch: string, platform: string): ApprovedPlatform {
  if (platform === 'linux' && arch === 'x64') return 'linux/amd64';
  if (platform === 'linux' && arch === 'arm64') return 'linux/arm64';
  throw new Error('Actual hardened requires a supported native Linux platform.');
}

function owner(): string {
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  if (!uid || !gid) throw new Error('Run Personal Budget as your regular Linux user, not as root.');
  return uid + ':' + gid;
}

export function selectApprovedRuntime(policy: ApprovedRuntimePolicy, platform: ApprovedPlatform, user: string): ValidatedActualRuntime {
  const selected = policy.platforms[platform];
  if (!selected || !/^[1-9]\d*:[1-9]\d*$/u.test(user)) throw new Error('This native platform or owner is not approved for Actual hardened.');
  const identity = parseHardenedIdentity({ variant: 'hardened', version: '26.12.0', imageId: selected.imageId, platform });
  return { identity, image: policy.reference, manifestDigest: selected.manifestDigest, sourceCommit: policy.sourceCommit,
    user, containerName: 'personal-budget-actual', synthetic: false };
}

async function ownPath(path: string, directory: boolean, missing = false): Promise<boolean> {
  const info = await lstat(path).catch((error: unknown) => {
    if (missing && error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return false;
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile()) ||
      info.uid !== process.getuid?.() || info.gid !== process.getgid?.() ||
      (info.mode & 0o077) !== 0 || await realpath(path) !== path) {
    throw new Error('Actual hardened paths must be private real files or directories owned by the runtime user.');
  }
  return true;
}

async function readPolicy(root: string): Promise<ApprovedRuntimePolicy> {
  if (await realpath(root) !== root) throw new Error('Use a real Linux project directory.');
  const path = join(root, 'infrastructure/actual/approved-runtime.json');
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o022) !== 0 || await realpath(path) !== path) {
    throw new Error('The protected Actual runtime policy is not a regular source file.');
  }
  return parseApprovedRuntimePolicy(JSON.parse(await readFile(path, 'utf8')) as unknown);
}

export async function assertApprovedComposeSource(root: string, policy: ApprovedRuntimePolicy): Promise<void> {
  const path = join(root, 'compose.yaml');
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o022) !== 0 || await realpath(path) !== path) {
    throw new Error('The approved Actual Compose source is not a regular protected file.');
  }
  const bytes = await readFile(path);
  if (createHash('sha256').update(bytes).digest('hex') !== policy.composeSha256 ||
      !bytes.toString('utf8').includes('          create_host_path: false\n')) {
    throw new Error('The actual Compose source differs from the approved immutable runtime configuration.');
  }
}

export async function resolveApprovedRuntimeForHost(root: string): Promise<ValidatedActualRuntime> {
  assertNoRuntimeEnvironmentOverrides(process.env);
  const policy = await readPolicy(root);
  await assertApprovedComposeSource(root, policy);
  return selectApprovedRuntime(policy, nativePlatform(process.arch, process.platform), owner());
}

export function hardenedPaths(root: string): ApprovedBackupPaths & { readonly dataDirectory: string; readonly hardenedRoot: string } {
  const hardenedRoot = join(root, '.local', 'hardened');
  return {
    hardenedRoot, dataDirectory: join(hardenedRoot, 'actual-server-data'),
    legacyData: join(hardenedRoot, 'actual-api'), appState: join(hardenedRoot, 'app-state'),
    backupDirectory: join(hardenedRoot, 'backups'), keyFile: join(hardenedRoot, 'backup-key.bin'),
  };
}

export function parseApprovedEnvironmentFile(source: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(parseEnv(source))) {
    if (typeof value !== 'string') throw new Error('The local environment is invalid.');
    values[name] = value;
  }
  return values;
}

export function assertApprovedEnvironment(values: Record<string, string>, root: string, runtime: ValidatedActualRuntime): void {
  const paths = hardenedPaths(root);
  const expectedLocalPath = (path: string) => './' + relative(root, path).replaceAll('\\', '/');
  const expected = {
    ACTUAL_RUNTIME_PLATFORM: runtime.identity.platform, ACTUAL_RUNTIME_USER: runtime.user,
    ACTUAL_SERVER_URL: 'http://127.0.0.1:5006', APP_HOST: '127.0.0.1', APP_PORT: '3000',
    ACTUAL_SERVER_DATA_DIR: expectedLocalPath(paths.dataDirectory), ACTUAL_DATA_DIR: expectedLocalPath(paths.legacyData),
    APP_STATE_DIR: expectedLocalPath(paths.appState), BACKUP_DIR: expectedLocalPath(paths.backupDirectory),
    BACKUP_ENCRYPTION_KEY_FILE: expectedLocalPath(paths.keyFile),
  };
  if (Object.keys(values).some((name) => name === 'ACTUAL_IMAGE' || /^(DOCKER_|COMPOSE_|ACTUAL_CANDIDATE_)/u.test(name)) ||
      Object.entries(expected).some(([name, value]) => values[name] !== value)) {
    throw new Error('The existing local configuration is not the approved hardened installation. Preserve the environment, data and backups.');
  }
}

export async function readApprovedLocalConfig(root: string): Promise<ApprovedLocalConfig> {
  const runtime = await resolveApprovedRuntimeForHost(root);
  const path = join(root, '.env');
  await ownPath(path, false);
  const values = parseApprovedEnvironmentFile(await readFile(path, 'utf8'));
  assertApprovedEnvironment(values, root, runtime);
  return { runtime, ...hardenedPaths(root), values };
}

export async function assertApprovedOfflineConfiguration(root: string): Promise<void> {
  await readApprovedLocalConfig(root);
}

export function enrollment(runtime: ValidatedActualRuntime) {
  return { schemaVersion: 1, reference: runtime.image, platform: runtime.identity.platform,
    imageId: runtime.identity.imageId, sourceCommit: runtime.sourceCommit, user: runtime.user };
}

export async function assertEnrollment(root: string, runtime: ValidatedActualRuntime): Promise<void> {
  const local = join(root, '.local');
  const paths = hardenedPaths(root);
  await ownPath(local, true);
  await ownPath(paths.hardenedRoot, true);
  for (const name of legacyPaths) {
    const present = await lstat(join(local, name)).then(() => true, (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
      throw error;
    });
    if (present) throw new Error('Existing data from a previous installation was found. Automatic migration is blocked.');
  }
  const prepared = join(paths.hardenedRoot, '.prepared-runtime.json');
  await ownPath(prepared, false);
  const value = object(JSON.parse(await readFile(prepared, 'utf8')) as unknown);
  const expected = enrollment(runtime);
  if (Object.keys(value).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([name, entry]) => value[name] !== entry)) {
    throw new Error('The prepared hardened installation does not match the approved runtime. Preserve existing data.');
  }
}

export async function assertApprovedBackupPaths(root: string, paths: ApprovedBackupPaths): Promise<void> {
  const expected = hardenedPaths(root);
  for (const name of ['legacyData', 'appState', 'backupDirectory', 'keyFile'] as const) {
    if (paths[name] !== expected[name]) throw new Error('Actual hardened backup paths must match the approved local layout.');
  }
  await ownPath(join(root, '.local'), true);
  await ownPath(expected.hardenedRoot, true);
  await ownPath(paths.legacyData, true);
  await ownPath(paths.appState, true);
  await ownPath(paths.backupDirectory, true);
  await ownPath(paths.keyFile, false, true);
}

export async function assertApprovedArchivePath(archive: string, backupDirectory: string): Promise<void> {
  if (dirname(archive) !== backupDirectory || !basename(archive).endsWith('.tar.gz.enc')) {
    throw new Error('Full restore requires an encrypted archive in the approved hardened backup directory.');
  }
  await ownPath(archive, false);
  await ownPath(archive + '.sha256', false);
}

export function assertLocalDockerContext(current: string, endpoint: string): void {
  if (current.trim() !== 'default' || endpoint.trim() !== 'unix:///var/run/docker.sock') {
    throw new Error('Use the local default Docker context at unix:///var/run/docker.sock.');
  }
}

async function assertLocalDocker(root: string): Promise<void> {
  assertNoRuntimeEnvironmentOverrides(process.env);
  const options = { cwd: root, encoding: 'utf8' as const };
  const [context, endpoint] = await Promise.all([
    exec('docker', ['context', 'show'], options),
    exec('docker', ['--context', 'default', 'context', 'inspect', 'default', '--format', '{{.Endpoints.docker.Host}}'], options),
  ]);
  assertLocalDockerContext(context.stdout, endpoint.stdout);
}

export async function runApprovedDocker(root: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  const started=performance.now();
  try{
    await assertLocalDocker(root);
    let commandArgs = args;
    if (args[0] === 'compose') {
      await assertApprovedComposeSource(root, await readPolicy(root));
      if (args.slice(1).some((arg) => /^(--file(?:=|$)|-f$|--env-file(?:=|$)|--project-name(?:=|$)|-p$|--project-directory(?:=|$)|--profile(?:=|$))/u.test(arg))) {
        throw new Error('Compose overrides are not allowed for Actual hardened.');
      }
      commandArgs = ['compose', '--file', join(root, 'compose.yaml'), '--project-name', project,
        '--env-file', join(root, '.env'), ...args.slice(1)];
    }
    return await exec('docker', ['--context', 'default', ...commandArgs], { cwd: root, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 });
  }finally{recordRestoreProofMetric('docker-command',performance.now()-started);}
}

export function assertNativeDaemon(fields: string, platform: ApprovedPlatform): void {
  const normalized = fields.trim().replace(/x86_64$/u, 'amd64').replace(/aarch64$/u, 'arm64');
  if (normalized !== platform) throw new Error('The local Docker daemon does not match the approved native platform.');
}

async function assertDaemon(root: string, runtime: ValidatedActualRuntime): Promise<void> {
  const info = await runApprovedDocker(root, ['info', '--format', '{{.OSType}}/{{.Architecture}}']);
  assertNativeDaemon(info.stdout, runtime.identity.platform as ApprovedPlatform);
}

function exactly(value: unknown, expected: unknown): boolean {
  return JSON.stringify(value) === JSON.stringify(expected);
}

interface ApprovedImageExecution {
  readonly environment: readonly string[];
  readonly workingDirectory: string;
}

function normalizedRuntimeEnvironment(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('The approved Actual runtime environment is invalid.');
  const names = new Set<string>();
  const entries: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') throw new Error('The approved Actual runtime environment is invalid.');
    const separator = entry.indexOf('=');
    const name = entry.slice(0, separator);
    if (separator <= 0 || names.has(name)) throw new Error('The approved Actual runtime environment is invalid.');
    names.add(name);
    entries.push(entry);
  }
  return entries.sort();
}

export function assertLoadedApprovedImage(value: unknown, runtime: ValidatedActualRuntime): ApprovedImageExecution {
  const image = object(Array.isArray(value) && value.length === 1 ? value[0] : null);
  const config = object(image.Config);
  const labels = object(config.Labels);
  const child = runtime.image.split('@')[0] + '@' + runtime.manifestDigest;
  if (image.Id !== runtime.identity.imageId || string(image.Os) + '/' + string(image.Architecture) !== runtime.identity.platform ||
      !Array.isArray(image.RepoDigests) || (!image.RepoDigests.includes(runtime.image) && !image.RepoDigests.includes(child)) ||
      config.User !== '1000:1000' || !exactly(config.Entrypoint, entrypoint) || !exactly(config.Cmd, command) ||
      labels['org.opencontainers.image.version'] !== '26.12.0' ||
      labels['org.opencontainers.image.source'] !== sourceRepository ||
      labels['org.opencontainers.image.revision'] !== runtime.sourceCommit) {
    throw new Error('The local Actual image does not match the approved immutable identity.');
  }
  const workingDirectory = string(config.WorkingDir);
  if (!workingDirectory.startsWith('/')) throw new Error('The approved Actual image has an invalid working directory.');
  return { environment: normalizedRuntimeEnvironment(config.Env), workingDirectory };
}

async function inspectApprovedImage(root: string, runtime: ValidatedActualRuntime): Promise<ApprovedImageExecution> {
  const image = await runApprovedDocker(root, ['image', 'inspect', runtime.image]);
  return assertLoadedApprovedImage(JSON.parse(image.stdout) as unknown, runtime);
}

export async function pullApprovedRuntime(root: string, runtime: ValidatedActualRuntime): Promise<void> {
  await assertDaemon(root, runtime);
  await runApprovedDocker(root, ['pull', '--platform', runtime.identity.platform, runtime.image]);
  await inspectApprovedImage(root, runtime);
}

function expectedComposeVolume(value: unknown, dataDirectory: string, sourceVerified: boolean): boolean {
  if (!Array.isArray(value) || value.length !== 1) return false;
  const volume = object(value[0]);
  if (volume.type !== 'bind' || volume.source !== dataDirectory || volume.target !== '/data') return false;
  if (!Object.hasOwn(volume, 'bind')) return sourceVerified;
  if (volume.bind === null || typeof volume.bind !== 'object' || Array.isArray(volume.bind)) return false;
  const bind = object(volume.bind);
  return Object.hasOwn(bind, 'create_host_path') ? bind.create_host_path === false : sourceVerified;
}

function expectedComposePort(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 1) return false;
  const port = object(value[0]);
  return port.host_ip === '127.0.0.1' && port.target === 5006 && String(port.published) === '5006';
}

function expectedSecurityOptions(value: unknown): boolean {
  return exactly(value, ['no-new-privileges:true']) || exactly(value, ['no-new-privileges']);
}

function expectedComposeIdentity(actual: Record<string, unknown>, runtime: ValidatedActualRuntime): boolean {
  return actual.image === runtime.image && actual.platform === runtime.identity.platform &&
    actual.user === runtime.user && actual.container_name === runtime.containerName && actual.build === undefined &&
    actual.pull_policy === 'never' && actual.entrypoint == null && actual.command == null;
}

function expectedComposeProtection(actual: Record<string, unknown>): boolean {
  return actual.read_only === true && (actual.restart ?? 'no') === 'no' && actual.init === true &&
    exactly(actual.cap_drop, ['ALL']) && exactly(actual.cap_add ?? [], []) && expectedSecurityOptions(actual.security_opt) &&
    exactly(actual.tmpfs, ['/tmp:rw,noexec,nosuid,nodev,size=64m']) && (actual.privileged ?? false) === false;
}

export function assertRuntimeComposeDocument(value: unknown, runtime: ValidatedActualRuntime, dataDirectory: string, sourceVerified = false): void {
  const services = object(object(value).services);
  const actual = object(services.actual);
  if (Object.keys(services).length !== 1 || !expectedComposeIdentity(actual, runtime) || !expectedComposeProtection(actual) ||
      !expectedComposeVolume(actual.volumes, dataDirectory, sourceVerified) || !expectedComposePort(actual.ports)) {
    throw new Error('The effective Compose configuration is not the approved hardened service.');
  }
}

export async function assertApprovedRuntime(root: string, dataDirectory: string): Promise<ValidatedActualRuntime> {
  const config = await readApprovedLocalConfig(root);
  if (dataDirectory !== config.dataDirectory) throw new Error('Actual data path is not the approved hardened directory.');
  await assertEnrollment(root, config.runtime);
  await ownPath(dataDirectory, true);
  await assertHardenedDataDirectory(dataDirectory, true);
  await assertDaemon(root, config.runtime);
  await inspectApprovedImage(root, config.runtime);
  const compose = await runApprovedDocker(root, ['compose', 'config', '--format', 'json']);
  assertRuntimeComposeDocument(JSON.parse(compose.stdout) as unknown, config.runtime, dataDirectory, true);
  return config.runtime;
}

function expectedContainerHealthcheck(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const health = object(value);
  const fields = ['Test', 'Interval', 'Timeout', 'Retries', 'StartPeriod', 'StartInterval'];
  const test = ['CMD', 'node', '-e',
    "fetch('http://127.0.0.1:5006/').then((r)=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"];
  return Object.keys(health).every((name) => fields.includes(name)) &&
    exactly(health.Test, test) && health.Interval === 10_000_000_000 && health.Timeout === 5_000_000_000 &&
    health.Retries === 6 && health.StartPeriod === 30_000_000_000 &&
    (health.StartInterval === undefined || health.StartInterval === 0 || health.StartInterval === 5_000_000_000);
}

function expectedContainerMounts(value: unknown, tmpfs: unknown, dataDirectory: string): boolean {
  if (!Array.isArray(value) || value.length !== 1) return false;
  const mount = object(value[0]);
  return mount.Type === 'bind' && mount.Source === dataDirectory && mount.Destination === '/data' &&
    mount.RW === true && mount.Propagation === 'rprivate' &&
    exactly(tmpfs, { '/tmp': 'rw,noexec,nosuid,nodev,size=64m' });
}

function expectedHostIsolation(host: Record<string, unknown>): boolean {
  return host.Init === true && host.Memory === 1073741824 && host.NanoCpus === 2000000000 && host.PidsLimit === 512 &&
    host.NetworkMode === project + '_default' && host.PidMode === '' &&
    (host.IpcMode === 'private' || host.IpcMode === 'shareable') && host.UTSMode === '' &&
    host.PublishAllPorts === false &&
    [host.GroupAdd, host.Devices, host.DeviceRequests, host.DeviceCgroupRules, host.VolumesFrom]
      .every((entry) => exactly(entry ?? [], []));
}

function expectedContainerExecution(config: Record<string, unknown>, runtime: ValidatedActualRuntime, execution: ApprovedImageExecution): boolean {
  return config.Image === runtime.image && config.User === runtime.user && exactly(config.Entrypoint, entrypoint) &&
    exactly(config.Cmd, command) && config.WorkingDir === execution.workingDirectory &&
    exactly(normalizedRuntimeEnvironment(config.Env), execution.environment) && expectedContainerHealthcheck(config.Healthcheck);
}

function expectedContainerProtection(host: Record<string, unknown>): boolean {
  return host.ReadonlyRootfs === true && host.Privileged === false && object(host.RestartPolicy).Name === 'no' &&
    exactly(host.CapDrop, ['ALL']) && exactly(host.CapAdd ?? [], []) && expectedSecurityOptions(host.SecurityOpt) &&
    exactly(host.PortBindings, { '5006/tcp': [{ HostIp: '127.0.0.1', HostPort: '5006' }] }) && expectedHostIsolation(host);
}

export function assertInspectedRuntimeContainer(
  value: unknown, runtime: ValidatedActualRuntime, dataDirectory: string, execution: ApprovedImageExecution,
): 'running' | 'stopped' {
  const item = object(Array.isArray(value) && value.length === 1 ? value[0] : null);
  const config = object(item.Config);
  const host = object(item.HostConfig);
  const state = object(item.State);
  if (item.Image !== runtime.identity.imageId || item.Name !== '/' + runtime.containerName ||
      !expectedContainerExecution(config, runtime, execution) || !expectedContainerProtection(host) ||
      !expectedContainerMounts(item.Mounts, host.Tmpfs, dataDirectory) || typeof state.Running !== 'boolean') {
    throw new Error('The existing Actual container is not the approved hardened runtime. It will not be stopped, replaced or restarted.');
  }
  return state.Running ? 'running' : 'stopped';
}

export async function existingActualContainer(root: string): Promise<string | null> {
  const result = await runApprovedDocker(root, ['container', 'ls', '-a', '--filter', 'name=^/personal-budget-actual$', '--format', '{{.ID}}', '--no-trunc']);
  const id = result.stdout.trim();
  if (!id) return null;
  if (!/^[a-f0-9]{64}$/u.test(id)) throw new Error('Cannot identify the existing Actual container safely.');
  return id;
}

async function inspectVerifiedContainer(root: string, runtime: ValidatedActualRuntime, dataDirectory: string, expectedId?: string): Promise<{
  status: 'running' | 'stopped'; value: unknown;
} | null> {
  const id = await existingActualContainer(root);
  if (expectedId !== undefined && id !== expectedId) throw new Error('Actual container identity changed.');
  if (id === null) return null;
  const compose = await runApprovedDocker(root, ['compose', 'ps', '--all', '--quiet', '--no-trunc', 'actual']);
  if (compose.stdout.trim() !== id) throw new Error('An existing Actual container belongs to a different Compose project. Preserve it and its data.');
  const execution = await inspectApprovedImage(root, runtime);
  const inspected = await runApprovedDocker(root, ['container', 'inspect', id]);
  const value: unknown = JSON.parse(inspected.stdout);
  if (expectedId !== undefined && (!Array.isArray(value) || object(value[0]).Id !== expectedId)) {
    throw new Error('Unexpected inspected Actual container identity.');
  }
  return { status: assertInspectedRuntimeContainer(value, runtime, dataDirectory, execution), value };
}

export async function inspectApprovedContainer(root: string, runtime: ValidatedActualRuntime, dataDirectory: string): Promise<'absent' | 'running' | 'stopped'> {
  return (await inspectVerifiedContainer(root, runtime, dataDirectory))?.status ?? 'absent';
}

export function readInspectedRuntimeHealth(value: unknown): boolean {
  const item = object(Array.isArray(value) && value.length === 1 ? value[0] : null);
  const state = object(item.State);
  if (state.Running !== true) throw new Error('Actual hardened is not running.');
  const health = object(state.Health).Status;
  if (health === 'healthy') return true;
  if (health === 'starting') return false;
  throw new Error('Actual hardened healthcheck is unhealthy or unverified.');
}

export async function inspectApprovedContainerHealth(root: string, runtime: ValidatedActualRuntime, dataDirectory: string, expectedId?: string): Promise<boolean> {
  const result = await inspectVerifiedContainer(root, runtime, dataDirectory, expectedId);
  if (result?.status !== 'running') throw new Error('Actual hardened is not running.');
  return readInspectedRuntimeHealth(result.value);
}

export async function assertRuntimeContainer(
  root: string, runtime: ValidatedActualRuntime, dataDirectory: string,
  required: 'running' | 'stopped' | 'optional' | 'stopped-or-absent',
): Promise<void> {
  const status = await inspectApprovedContainer(root, runtime, dataDirectory);
  if ((required === 'running' && status !== 'running') || (required === 'stopped' && status !== 'stopped') ||
      (required === 'stopped-or-absent' && status === 'running')) {
    throw new Error('Actual hardened is not in the required running or stopped state.');
  }
}

/** Read-only repeated observation of an already privately captured full
 * stopped container ID. Compose membership establishes the first exact ID;
 * the full inspect and final name lookup independently agree. This neither
 * captures a new owner nor grants movement/start authority, and does not
 * promise continuous absence of unrelated Docker writers. */
export async function assertExactStoppedRuntimeContainer(root:string,runtime:ValidatedActualRuntime,dataDirectory:string,id:string):Promise<void>{
  if(!/^[a-f0-9]{64}$/u.test(id)||dataDirectory!==join(root,'.local','hardened','actual-server-data'))throw new Error('Cannot identify the existing Actual container safely.');
  const compose=await runApprovedDocker(root,['compose','ps','--all','--quiet','--no-trunc','actual']);
  if(compose.stdout.trim()!==id)throw new Error('An existing Actual container belongs to a different Compose project. Preserve it and its data.');
  const execution=await inspectApprovedImage(root,runtime),inspected=await runApprovedDocker(root,['container','inspect',id]),value:unknown=JSON.parse(inspected.stdout);
  const item=object(Array.isArray(value)&&value.length===1?value[0]:null),labels=object(object(item.Config).Labels);
  if(item.Id!==id||labels['com.docker.compose.project']!==project||labels['com.docker.compose.service']!=='actual'||
    assertInspectedRuntimeContainer(value,runtime,dataDirectory,execution)!=='stopped'||await existingActualContainer(root)!==id){
    throw new Error('The exact approved stopped Actual container is unconfirmed. Preserve it and its data.');
  }
}
