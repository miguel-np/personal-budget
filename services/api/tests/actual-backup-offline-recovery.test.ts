import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type * as Net from 'node:net';
import type * as RuntimePreflight from '../../../scripts/actual-runtime-preflight.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encryptBackupFile } from '../../../scripts/backup-encryption.js';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import { HARDENED_IMAGE, HARDENED_MARKER, type HardenedRuntimeIdentity } from '../../../scripts/actual-runtime-provenance.js';
import { runActualBackupCommand } from '../../../scripts/actual-backup.js';

const preflight = vi.hoisted(() => ({
  readApprovedLocalConfig: vi.fn(),
  assertApprovedBackupPaths: vi.fn(),
  assertApprovedRuntime: vi.fn(),
  assertApprovedArchivePath: vi.fn(),
  assertRuntimeContainer: vi.fn(),
  runApprovedDocker: vi.fn(),
}));
vi.mock('../../../scripts/actual-runtime-preflight.js', async (importOriginal) => ({
  ...await importOriginal<typeof RuntimePreflight>(), ...preflight,
}));
vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof Net>();
  const { EventEmitter } = await import('node:events');
  return {
    ...actual,
    createConnection: () => {
      const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
      queueMicrotask(() => socket.emit('error', Object.assign(new Error('synthetic refused connection'), { code: 'ECONNREFUSED' })));
      return socket;
    },
  };
});

const roots: string[] = [];
const budgetKey = 'a'.repeat(64);
const marker = (key = budgetKey) => JSON.stringify({ version: 1, budgetKey: key }) + '\n';
const preference = (theme: string) => JSON.stringify({ theme, locale: 'es-ES', setupCompleted: true, analysisHistoryMonths: 12 }) + '\n';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'personal-budget-offline-recovery-'));
  roots.push(root);
  await mkdir(join(root, '.local'), { mode: 0o700 });
  const hardened = join(root, '.local', 'hardened');
  await mkdir(hardened, { mode: 0o700 });
  const config = {
    dataDirectory: join(hardened, 'actual-server-data'), legacyData: join(hardened, 'actual-api'),
    appState: join(hardened, 'app-state'), backupDirectory: join(hardened, 'backups'), keyFile: join(hardened, 'backup-key.bin'),
  };
  const target = join(config.appState, 'budgets', budgetKey);
  await mkdir(target, { recursive: true, mode: 0o700 });
  await mkdir(config.dataDirectory, { mode: 0o700 });
  await writeFile(join(config.dataDirectory, 'untouched'), 'synthetic ledger sentinel');
  await writeFile(join(target, '.personal-budget-context.json'), marker());
  await writeFile(join(target, 'app-preferences.json'), preference('light'));
  preflight.readApprovedLocalConfig.mockResolvedValue(config);
  preflight.assertApprovedBackupPaths.mockResolvedValue(undefined);
  for (const mock of [preflight.assertApprovedRuntime, preflight.assertApprovedArchivePath, preflight.assertRuntimeContainer, preflight.runApprovedDocker]) {
    mock.mockImplementation(() => { throw new Error('Offline partition restore must not invoke a runtime operation.'); });
  }
  return { root, hardened, target, config };
}

async function makeStaticArchive(root: string, runtime?: HardenedRuntimeIdentity) {
  const bundle = join(root, 'personal-budget-backup');
  const app = join(bundle, 'personal-budget-state');
  const partition = join(app, 'budgets', budgetKey);
  await mkdir(join(bundle, 'actual-server-data'), { recursive: true });
  if (runtime) await writeFile(join(bundle, 'actual-server-data', HARDENED_MARKER), HARDENED_IMAGE + '\n');
  await mkdir(join(app, 'legacy', 'documents'), { recursive: true });
  await mkdir(join(partition, 'documents'), { recursive: true });
  await writeFile(join(partition, '.personal-budget-context.json'), marker());
  const state = preference('dark');
  await writeFile(join(partition, 'app-preferences.json'), state);
  const documents = { directory: 'documents', files: [] };
  const manifest = {
    format: 'personal-budget-backup', schemaVersion: runtime ? 4 : 3, createdAt: '2026-12-24T00:00:00Z',
    actualServerData: { root: 'actual-server-data', runtime },
    personalBudgetState: {
      root: 'personal-budget-state', legacy: { directory: 'legacy', files: [], documents },
      budgets: [{ key: budgetKey, directory: 'budgets/' + budgetKey,
        files: [{ name: 'app-preferences.json', sizeBytes: Buffer.byteLength(state), sha256: createHash('sha256').update(state).digest('hex') }],
        documents }],
      legacyOwnerBudgetKey: null,
    },
    exclusions: [],
  };
  await writeFile(join(bundle, 'backup-manifest.json'), JSON.stringify(manifest) + '\n');
  const plaintext = join(root, 'synthetic.tar.gz');
  const archive = plaintext + '.enc';
  const keyFile = join(root, 'historical-synthetic.key');
  const key = randomBytes(32);
  execFileSync('tar', ['-czf', plaintext, '-C', root, 'personal-budget-backup']);
  await encryptBackupFile(plaintext, archive, key);
  const digest = createHash('sha256').update(await readFile(archive)).digest('hex');
  await writeFile(archive + '.sha256', checksumSidecarContents(archive, digest), { mode: 0o600 });
  await writeFile(keyFile, key, { mode: 0o600 });
  await chmod(keyFile, 0o640);
  return { archive, keyFile, key };
}

function expectNoDocker(): void {
  for (const mock of [preflight.assertApprovedRuntime, preflight.assertApprovedArchivePath, preflight.assertRuntimeContainer, preflight.runApprovedDocker]) expect(mock).not.toHaveBeenCalled();
}

afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it.skipIf(process.platform === 'win32')('verifies a full encrypted backup without replacing either store or restarting Actual', async () => {
  const { root, config, target } = await fixture();
  const identity = { variant: 'hardened', version: '26.12.0', imageId: 'sha256:' + 'd'.repeat(64), platform: 'linux/amd64' } as const;
  const { archive, key } = await makeStaticArchive(root, identity);
  await writeFile(config.keyFile, key, { mode: 0o600 });
  await writeFile(join(config.dataDirectory, HARDENED_MARKER), HARDENED_IMAGE + '\n');
  preflight.assertApprovedRuntime.mockResolvedValue({ identity });
  preflight.assertApprovedArchivePath.mockResolvedValue(undefined);
  preflight.assertRuntimeContainer.mockResolvedValue(undefined);
  await expect(runActualBackupCommand(root, ['verify', archive])).resolves.toEqual({ kind: 'verify' });
  preflight.assertApprovedRuntime.mockResolvedValue({ identity: { ...identity, platform: 'linux/arm64' } });
  await expect(runActualBackupCommand(root, ['verify', archive])).rejects.toThrow(/platform differs/);
  expect(preflight.runApprovedDocker).not.toHaveBeenCalled();
  expect(await readFile(join(target, 'app-preferences.json'), 'utf8')).toBe(preference('light'));
  expect(await readFile(join(config.dataDirectory, 'untouched'), 'utf8')).toBe('synthetic ledger sentinel');
});

describe.skipIf(process.platform === 'win32')('offline selected app-state recovery', () => {
  it('restores a matching authenticated static v3 partition without Docker, changing an Actual file or rewriting its explicit key', async () => {
    const { root, hardened, target, config } = await fixture();
    const { archive, keyFile, key } = await makeStaticArchive(root);
    const archiveBefore = await readFile(archive);
    const modeBefore = (await lstat(keyFile)).mode;
    const result = await runActualBackupCommand(root, ['restore', archive, '--confirm-data-restore', '--budget-key', budgetKey, '--key-file', keyFile]);
    expect(result.kind).toBe('selected-restore');
    expect(await readFile(join(target, 'app-preferences.json'), 'utf8')).toBe(preference('dark'));
    expect(await readFile(join(config.dataDirectory, 'untouched'), 'utf8')).toBe('synthetic ledger sentinel');
    expect(await readFile(archive)).toEqual(archiveBefore);
    expect(await readFile(keyFile)).toEqual(key);
    expect((await lstat(keyFile)).mode).toBe(modeBefore);
    await expect(lstat(join(hardened, '.runtime-operation.lock'))).rejects.toThrow(/ENOENT/);
    expectNoDocker();
  });
  it('blocks recovery while a fresh initialization is incomplete without touching Docker or the archive', async () => {
    const { root, hardened, target } = await fixture();
    await writeFile(join(hardened, '.fresh-actual-prepared.json'), JSON.stringify({
      version: 1, id: '00000000-0000-4000-8000-000000000001', passwordHash: 'a'.repeat(64), runtime: {},
    }), { mode: 0o600 });
    const archive = join(root, 'missing.tar.gz.enc');
    await expect(runActualBackupCommand(root, ['restore', archive, '--confirm-data-restore', '--budget-key', budgetKey]))
      .rejects.toThrow(/primera instalación no se ha verificado/);
    expect(await readFile(join(target, 'app-preferences.json'), 'utf8')).toBe(preference('light'));
    expectNoDocker();
  });
  it('rejects a mismatched existing partition before key or archive reads and before acquiring a lock', async () => {
    const { root, hardened, target } = await fixture();
    await writeFile(join(target, '.personal-budget-context.json'), marker('b'.repeat(64)));
    await expect(runActualBackupCommand(root, ['restore', join(root, 'missing.tar.gz.enc'), '--confirm-data-restore', '--budget-key', budgetKey, '--key-file', join(root, 'missing.key')]))
      .rejects.toThrow(/No matching existing hardened budget state partition/);
    expect(await readFile(join(target, 'app-preferences.json'), 'utf8')).toBe(preference('light'));
    await expect(lstat(join(hardened, '.runtime-operation.lock'))).rejects.toThrow(/ENOENT/);
    expectNoDocker();
  });
  it('rejects an incorrect explicit key without changing the existing partition, archive or key mode', async () => {
    const { root, target } = await fixture();
    const { archive, keyFile } = await makeStaticArchive(root);
    const wrong = randomBytes(32);
    await writeFile(keyFile, wrong);
    const modeBefore = (await lstat(keyFile)).mode;
    const archiveBefore = await readFile(archive);
    await expect(runActualBackupCommand(root, ['restore', archive, '--confirm-data-restore', '--budget-key', budgetKey, '--key-file', keyFile]))
      .rejects.toThrow(/authentication failed/i);
    expect(await readFile(join(target, 'app-preferences.json'), 'utf8')).toBe(preference('light'));
    expect(await readFile(keyFile)).toEqual(wrong);
    expect((await lstat(keyFile)).mode).toBe(modeBefore);
    expect(await readFile(archive)).toEqual(archiveBefore);
    expectNoDocker();
  });
  it.each(['pending', 'corrupt'])('blocks full backup and restore with a %s creation marker before Docker or state writes', async status => {
    const { root, hardened, target, config } = await fixture();
    const markerPath = join(config.appState, '.first-budget-creation.json');
    const before = status === 'pending'
      ? JSON.stringify({ version: 1, id: '00000000-0000-4000-8000-000000000001', name: 'Synthetic', currency: 'EUR', status: 'pending' })
      : '{incomplete';
    await writeFile(markerPath, before, { mode: 0o600 });
    await expect(runActualBackupCommand(root, ['backup'])).rejects.toThrow(/budget creation is pending/i);
    await expect(runActualBackupCommand(root, ['restore', join(root, 'missing.tar.gz.enc'), '--confirm-data-restore'])).rejects.toThrow(/budget creation is pending/i);
    await expect(runActualBackupCommand(root, ['restore', join(root, 'missing.tar.gz.enc'), '--confirm-data-restore', '--budget-key', budgetKey])).rejects.toThrow(/budget creation is pending/i);
    expect(await readFile(markerPath, 'utf8')).toBe(before);
    expect(await readFile(join(target, 'app-preferences.json'), 'utf8')).toBe(preference('light'));
    expect(await readFile(join(config.dataDirectory, 'untouched'), 'utf8')).toBe('synthetic ledger sentinel');
    await expect(lstat(join(hardened, '.runtime-operation.lock'))).rejects.toThrow(/ENOENT/);
    expectNoDocker();
  });

  it('still permits matching selected restore with a completed creation marker and preserves it byte-for-byte', async () => {
    const { root, config, target } = await fixture();
    const { archive, keyFile } = await makeStaticArchive(root);
    const markerPath = join(config.appState, '.first-budget-creation.json');
    const before = JSON.stringify({
      version: 1, id: '00000000-0000-4000-8000-000000000001', name: 'Synthetic', currency: 'EUR', status: 'completed', budgetKey,
      verifiedRemote: { cloudFileId: '00000000-0000-4000-8000-000000000002', syncId: '00000000-0000-4000-8000-000000000003', categoryDigest: 'a'.repeat(64) },
    });
    await writeFile(markerPath, before, { mode: 0o600 });
    const result = await runActualBackupCommand(root, ['restore', archive, '--confirm-data-restore', '--budget-key', budgetKey, '--key-file', keyFile]);
    expect(result.kind).toBe('selected-restore');
    expect(await readFile(markerPath, 'utf8')).toBe(before);
    expect(await readFile(join(target, 'app-preferences.json'), 'utf8')).toBe(preference('dark'));
    expectNoDocker();
  });

});
