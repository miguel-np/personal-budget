import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import type * as Net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as RuntimePreflight from '../../../scripts/actual-runtime-preflight.js';
import { runActualBackupCommand } from '../../../scripts/actual-backup.js';
import { decryptBackupFile } from '../../../scripts/backup-encryption.js';
import { HARDENED_IMAGE, HARDENED_MARKER } from '../../../scripts/actual-runtime-provenance.js';

const preflight = vi.hoisted(() => ({
  readApprovedLocalConfig: vi.fn(), assertApprovedBackupPaths: vi.fn(),
  assertApprovedRuntime: vi.fn(), assertRuntimeContainer: vi.fn(),
  inspectApprovedContainer: vi.fn(), runApprovedDocker: vi.fn(),
}));
const controls = vi.hoisted(() => ({
  assertFreshInitializationComplete: vi.fn(), waitForApprovedActual: vi.fn(), apiRunning: false,
}));
vi.mock('../../../scripts/actual-runtime-preflight.js', async importOriginal => ({
  ...await importOriginal<typeof RuntimePreflight>(), ...preflight,
}));
vi.mock('../../../scripts/actual-fresh-initialization.js', () => ({
  assertFreshInitializationComplete: controls.assertFreshInitializationComplete,
}));
vi.mock('../../../scripts/actual-runtime-ready.js', () => ({
  waitForApprovedActual: controls.waitForApprovedActual,
}));
vi.mock('node:net', async importOriginal => {
  const net = await importOriginal<typeof Net>();
  const { EventEmitter } = await import('node:events');
  return {
    ...net, createConnection: () => {
      const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
      queueMicrotask(() => controls.apiRunning ? socket.emit('connect') :
        socket.emit('error', Object.assign(new Error('synthetic refused connection'), { code: 'ECONNREFUSED' })));
      return socket;
    },
  };
});
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof FsPromises>();
  return { ...fs, link: vi.fn(fs.link) };
});
const fs = await vi.importActual<typeof FsPromises>('node:fs/promises');
const roots: string[] = [];
const identity = { variant: 'hardened', version: '26.12.0', imageId: 'sha256:' + 'b'.repeat(64), platform: 'linux/amd64' };
const budget = 'a'.repeat(64);
const key = randomBytes(32);
async function fixture(existingKey = true) {
  const root = await mkdtemp(join(tmpdir(), 'pb-canonical-backup-engine-'));
  roots.push(root);
  const local = join(root, '.local'), hardened = join(local, 'hardened');
  await mkdir(local, { mode: 0o700 });
  await mkdir(hardened, { mode: 0o700 });
  const config = {
    dataDirectory: join(hardened, 'actual-server-data'), legacyData: join(hardened, 'actual-api'),
    appState: join(hardened, 'app-state'), backupDirectory: join(hardened, 'backups'), keyFile: join(hardened, 'backup-key.bin'),
  };
  for (const dir of [config.dataDirectory, config.legacyData, config.appState, config.backupDirectory]) await mkdir(dir, { mode: 0o700 });
  const partition = join(config.appState, 'budgets', budget);
  await mkdir(join(config.appState, 'budgets'), { mode: 0o700 });
  await mkdir(partition, { mode: 0o700 });
  await writeFile(join(partition, '.personal-budget-context.json'), JSON.stringify({ version: 1, budgetKey: budget }));
  await writeFile(join(partition, 'app-preferences.json'), JSON.stringify({ theme: 'dark', locale: 'es-ES' }));
  await writeFile(join(config.dataDirectory, HARDENED_MARKER), HARDENED_IMAGE + '\n');
  await writeFile(join(config.dataDirectory, 'synthetic-data'), 'synthetic ledger sentinel');
  if (existingKey) await writeFile(config.keyFile, key, { mode: 0o600 });
  const lock = join(hardened, '.runtime-operation.lock');
  const runtime = { identity, image: HARDENED_IMAGE, synthetic: false };
  let runtimeState = 'running';
  const actions: string[] = [];
  preflight.readApprovedLocalConfig.mockResolvedValue(config);
  preflight.assertApprovedBackupPaths.mockResolvedValue(undefined);
  preflight.assertApprovedRuntime.mockResolvedValue(runtime);
  preflight.assertRuntimeContainer.mockImplementation(async (_root, _runtime, _dir, state) => {
    expect(await lstat(lock)).toMatchObject({ mode: expect.any(Number) });
    expect(state).toBe(runtimeState);
  });
  preflight.inspectApprovedContainer.mockImplementation(async () => runtimeState);
  preflight.runApprovedDocker.mockImplementation(async (_root, args: string[]) => {
    expect(await lstat(lock)).toMatchObject({ mode: expect.any(Number) });
    expect(args).toEqual(['compose', args[1], 'actual']);
    expect(['start', 'stop']).toContain(args[1]);
    actions.push(args[1]!);
    runtimeState = args[1] === 'stop' ? 'stopped' : 'running';
    return { stdout: '', stderr: '' };
  });
  return { root, hardened, config, partition, lock, actions };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function inspectArchive(f: Fixture, archive: string, originalKey: Buffer) {
  const output = join(f.root, 'verification.tar.gz');
  await decryptBackupFile(archive, output, originalKey);
  const rawManifest = execFileSync('tar', ['-xOzf', output, 'personal-budget-backup/backup-manifest.json']);
  const manifest = JSON.parse(rawManifest.toString('utf8'));
  expect(manifest).toMatchObject({ schemaVersion: 4, actualServerData: { runtime: identity }, personalBudgetState: { budgets: [{ key: budget }] } });
  expect(execFileSync('tar', ['-xOzf', output, 'personal-budget-backup/actual-server-data/synthetic-data'], { encoding: 'utf8' })).toBe('synthetic ledger sentinel');
  expect(await readFile(archive + '.sha256', 'utf8')).toBe(createHash('sha256').update(await readFile(archive)).digest('hex') + '  ' + archive.split('/').at(-1) + '\n');
  return manifest;
}
beforeEach(() => {
  vi.clearAllMocks(); controls.apiRunning = false;
  controls.assertFreshInitializationComplete.mockResolvedValue(undefined);
  controls.waitForApprovedActual.mockResolvedValue(undefined);
  vi.mocked(link).mockImplementation(fs.link);
});
afterEach(async () => {
  vi.mocked(link).mockReset(); vi.mocked(link).mockImplementation(fs.link);
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

describe.skipIf(process.platform !== 'linux')('canonical standalone backup durable publication', () => {
  it('authenticates actual encrypted v4 archive and restarts the same runtime once under the original lock', async () => {
    const f = await fixture();
    const result = await runActualBackupCommand(f.root, ['backup']);
    expect(result.kind).toBe('backup');
    if (result.kind !== 'backup') throw new Error('Expected backup');
    await inspectArchive(f, result.archive, key);
    expect(await lstat(result.archive)).toMatchObject({ nlink: 1 });
    expect(await lstat(result.archive + '.sha256')).toMatchObject({ nlink: 1 });
    expect(await readdir(f.config.backupDirectory)).toHaveLength(2);
    expect(await readFile(f.config.keyFile)).toEqual(key);
    expect(f.actions).toEqual(['stop', 'start']);
    expect(controls.waitForApprovedActual).toHaveBeenCalledTimes(1);
    await expect(lstat(f.lock)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('allows a deliberate second standalone backup after verified prior publication without overwriting the first pair or key', async () => {
    const f = await fixture();
    const first = await runActualBackupCommand(f.root, ['backup']);
    if (first.kind !== 'backup') throw Error('Expected backup');
    const original = await readFile(first.archive), sidecar = await readFile(first.archive + '.sha256');
    const second = await runActualBackupCommand(f.root, ['backup']);
    if (second.kind !== 'backup') throw Error('Expected backup');
    expect(second.archive).not.toBe(first.archive);
    expect(await readFile(first.archive)).toEqual(original);
    expect(await readFile(first.archive + '.sha256')).toEqual(sidecar);
    expect(await readFile(f.config.keyFile)).toEqual(key);
    expect(await readdir(f.config.backupDirectory)).toHaveLength(4);
    expect(f.actions).toEqual(['stop', 'start', 'stop', 'start']);
  });

  it('preserves encrypted stage and published pair when the archive link outcome is uncertain; refuses another backup', async () => {
    const f = await fixture();
    vi.mocked(link).mockImplementation(async (source, target) => {
      await fs.link(source, target);
      if (String(source).endsWith('.tar.gz.enc')) throw Error('synthetic uncertain link outcome');
    });
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    const paths = await readdir(f.config.backupDirectory);
    const stage = paths.find(name => name.startsWith('.backup-stage-'));
    const archive = paths.find(name => name.endsWith('.tar.gz.enc'));
    expect(stage).toBeDefined(); expect(archive).toBeDefined();
    const stagePath = join(f.config.backupDirectory, stage!);
    expect((await readdir(stagePath)).sort()).toEqual([archive!, archive! + '.sha256'].sort());
    expect(await readFile(join(stagePath, archive!))).toEqual(await readFile(join(f.config.backupDirectory, archive!)));
    expect(f.actions).toEqual(['stop']);
    expect(controls.waitForApprovedActual).not.toHaveBeenCalled();
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    expect(f.actions).toEqual(['stop']);
    expect(await readFile(f.config.keyFile)).toEqual(key);
  });

  it.each(['active-api', 'journal', 'history', 'unresolved-stage', 'stale-lock', 'first-budget'] as const)('rejects %s before any Docker state change or key creation', async kind => {
    const f = await fixture(false);
    if (kind === 'active-api') controls.apiRunning = true;
    if (kind === 'journal') await mkdir(join(f.hardened, '.maintenance-journal'), { mode: 0o700 });
    if (kind === 'history') await mkdir(join(f.hardened, '.maintenance-history'), { mode: 0o700 });
    if (kind === 'unresolved-stage') await mkdir(join(f.config.backupDirectory, '.backup-stage-abcdef'), { mode: 0o700 });
    if (kind === 'stale-lock') await writeFile(f.lock, 'synthetic stale marker', { mode: 0o600 });
    if (kind === 'first-budget') controls.assertFreshInitializationComplete.mockRejectedValueOnce(Error('synthetic bootstrap pending'));
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    expect(f.actions).toEqual([]);
    await expect(lstat(f.config.keyFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not replace a missing original key if a prior checksum exists without its archive', async () => {
    const f = await fixture(false);
    await writeFile(join(f.config.backupDirectory, 'prior.tar.gz.enc.sha256'), 'synthetic retained checksum', { mode: 0o600 });
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    expect(f.actions).toEqual([]);
    await expect(lstat(f.config.keyFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects shared original key inode without touching it or stopping Actual', async () => {
    const f = await fixture();
    const other = join(f.root, 'synthetic-key-copy-link');
    await fs.link(f.config.keyFile, other);
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    expect(f.actions).toEqual([]);
    expect(await readFile(other)).toEqual(key);
    expect(await lstat(other)).toMatchObject({ nlink: 2 });
  });

  it('detects original key drift during capture and never publishes or restarts', async () => {
    const f = await fixture();
    const originalDocker = preflight.runApprovedDocker.getMockImplementation()!;
    preflight.runApprovedDocker.mockImplementation(async (...args) => {
      const result = await originalDocker(...args);
      if (args[1][1] === 'stop') await writeFile(f.config.keyFile, Buffer.alloc(32, 3));
      return result;
    });
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    expect(f.actions).toEqual(['stop']);
    const names = await readdir(f.config.backupDirectory);
    expect(names.every(name => name.startsWith('.backup-stage-'))).toBe(true);
    expect(await readFile(f.config.keyFile)).toEqual(Buffer.alloc(32, 3));
  });

  it('keeps verified archive when exact restart readiness fails and does not retry start', async () => {
    const f = await fixture();
    controls.waitForApprovedActual.mockRejectedValueOnce(Error('synthetic readiness failure'));
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow(/Verified archive retained/);
    const paths = await readdir(f.config.backupDirectory);
    expect(paths).toHaveLength(2);
    expect(paths.some(name => name.endsWith('.tar.gz.enc'))).toBe(true);
    expect(f.actions).toEqual(['stop', 'start', 'stop']);
    expect(controls.waitForApprovedActual).toHaveBeenCalledTimes(1);
  });

  it('preserves standalone explicit first-copy key creation only in a positively empty backup directory', async () => {
    const f = await fixture(false);
    const result = await runActualBackupCommand(f.root, ['backup']);
    expect(result.kind).toBe('backup');
    if (result.kind !== 'backup') throw Error('Expected backup');
    const originalKey = await readFile(f.config.keyFile);
    expect(originalKey).toHaveLength(32);
    expect((await lstat(f.config.keyFile)).mode & 0o777).toBe(0o600);
    await inspectArchive(f, result.archive, originalKey);
  });
});
