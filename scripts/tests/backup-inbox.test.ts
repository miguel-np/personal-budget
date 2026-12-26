import { createHash } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBudgetStateSnapshot, validateBudgetStateSnapshot } from '../actual-backup-state-bundle.js';
import { createAppStateRestoreService } from '../actual-backup-state-restore.js';
import {
  MAX_STATE_FILE_BYTES, MAX_STATEMENT_INBOX_ENTRIES, migrateStatementInboxForRestore,
  validateStatementInbox, type BackupManifest,
} from '../backup-restore.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof fsPromises>();
  return { ...original, cp: vi.fn(original.cp) };
});

const keyA = 'a'.repeat(64);
const keyB = 'b'.repeat(64);
const entry = {
  id: '00000000-0000-4000-8000-000000000001',
  folderId: 'a'.repeat(64),
  name: 'synthetic.csv',
  format: 'csv',
  size: 100,
  digest: 'b'.repeat(64),
};
const inbox = {
  version: 1,
  salt: 'f'.repeat(64),
  entries: [
    { ...entry, status: 'new', needsReview: false, previewHash: 'c'.repeat(64) },
    { ...entry, id: '00000000-0000-4000-8000-000000000002', status: 'review', needsReview: false, previewHash: 'd'.repeat(64) },
    { ...entry, id: '00000000-0000-4000-8000-000000000003', status: 'imported', needsReview: false, previewHash: 'e'.repeat(64) },
    { ...entry, id: '00000000-0000-4000-8000-000000000004', name: 'synthetic.qfx', format: 'ofx', digest: 'a'.repeat(64), status: 'partial', needsReview: true, writeHashes: ['d'.repeat(64)] },
  ],
};
const reviewed = {
  version: 1,
  salt: inbox.salt,
  entries: [
    { ...entry, status: 'review', needsReview: true },
    { ...entry, id: '00000000-0000-4000-8000-000000000002', status: 'review', needsReview: true },
    inbox.entries[2],
    { ...inbox.entries[3], status: 'review', needsReview: true },
  ],
};
const tempRoots: string[] = [];
afterEach(async () => {
  for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'pb-inbox-test-'));
  tempRoots.push(root);
  const appDataDir = join(root, 'app');
  const legacyDataDir = join(root, 'legacy');
  const bundle = join(root, 'bundle');
  const appStateRoot = 'personal-budget-state';
  const assertDirectory = async (path: string, message: string) => {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(message);
  };
  const checksumFile = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex');
  const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
  const dependencies = { appDataDir, legacyDataDir, appStateRoot, assertDirectory, checksumFile, isMissing };
  for (const key of [keyA, keyB]) {
    const directory = join(appDataDir, 'budgets', key);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, '.personal-budget-context.json'), JSON.stringify({ version: 1, budgetKey: key }));
    await writeFile(join(directory, 'statement-inbox.json'), JSON.stringify(inbox));
  }
  const state = await buildBudgetStateSnapshot(join(bundle, appStateRoot), dependencies);
  const manifest: BackupManifest = {
    format: 'personal-budget-backup', schemaVersion: 3, createdAt: '2026-11-01T00:00:00Z',
    actualServerData: { root: 'actual-server-data' }, personalBudgetState: state, exclusions: [],
  };
  const validate = () => validateBudgetStateSnapshot(join(bundle, appStateRoot), manifest, dependencies);
  const restore = createAppStateRestoreService(dependencies);
  const readInbox = async (key: string) => JSON.parse(await readFile(join(appDataDir, 'budgets', key, 'statement-inbox.json'), 'utf8')) as unknown;
  return { root, bundle, appDataDir, manifest, validate, restore, readInbox, dependencies };
}

describe('statement inbox backup integration', () => {
  it('backs up v3 metadata unchanged and validates the inventory', async () => {
    const { bundle, manifest, validate } = await setup();
    await validate();
    expect(manifest.personalBudgetState.budgets?.[0]?.files.map((file) => file.name)).toContain('statement-inbox.json');
    expect(JSON.parse(await readFile(join(bundle, 'personal-budget-state', 'budgets', keyA, 'statement-inbox.json'), 'utf8'))).toEqual(inbox);
  });

  it('restores every partition in review and rolls back the exact prior state', async () => {
    const { root, bundle, appDataDir, manifest, validate, restore, readInbox } = await setup();
    await validate();
    const safety = join(root, 'safety');
    const before = await readFile(join(appDataDir, 'budgets', keyA, 'statement-inbox.json'));
    const snapshot = await restore.snapshotAppState(safety);
    await restore.installAppState(bundle, manifest);
    expect(await readInbox(keyA)).toEqual(reviewed);
    expect(await readInbox(keyB)).toEqual(reviewed);
    await restore.restoreAppStateFromSafety(safety, snapshot);
    expect(await readInbox(keyA)).toEqual(inbox);
    expect(await readInbox(keyB)).toEqual(inbox);
    expect(await readFile(join(appDataDir, 'budgets', keyA, 'statement-inbox.json'))).toEqual(before);
  });

  it('restores only the selected partition and retains its previous safety copy', async () => {
    const { root, bundle, manifest, validate, restore, readInbox } = await setup();
    await validate();
    const stage = join(root, 'stage');
    await mkdir(stage);
    const stagedBundle = join(stage, 'bundle');
    await cp(bundle, stagedBundle, { recursive: true });
    const result = await restore.restoreSelectedBudgetPartition({ stage, bundle: stagedBundle, manifest }, keyA);
    expect(await readInbox(keyA)).toEqual(reviewed);
    expect(await readInbox(keyB)).toEqual(inbox);
    const previous = await readFile(join(result.appStateSafetyCopy, 'previous-partition', 'statement-inbox.json'), 'utf8');
    expect(JSON.parse(previous)).toEqual(inbox);
  });

  it('preserves the target when selective migration fails', async () => {
    const { root, bundle, manifest, restore, readInbox } = await setup();
    const stage = join(root, 'stage');
    await mkdir(stage);
    const stagedBundle = join(stage, 'bundle');
    await cp(bundle, stagedBundle, { recursive: true });
    await writeFile(join(stagedBundle, 'personal-budget-state', 'budgets', keyA, 'statement-inbox.json'), '{"version":1,"entries":null}');
    await expect(restore.restoreSelectedBudgetPartition({ stage, bundle: stagedBundle, manifest }, keyA)).rejects.toThrow();
    expect(await readInbox(keyA)).toEqual(inbox);
    expect(await readInbox(keyB)).toEqual(inbox);
  });

  it('rolls back the exact selected partition if copying fails after moving it', async () => {
    const { root, bundle, manifest, restore, readInbox } = await setup();
    const stage = join(root, 'stage');
    await mkdir(stage);
    const stagedBundle = join(stage, 'bundle');
    await cp(bundle, stagedBundle, { recursive: true });
    const before = await readFile(join(root, 'app', 'budgets', keyA, 'statement-inbox.json'));
    vi.mocked(fsPromises.cp).mockRejectedValueOnce(new Error('synthetic copy failure'));
    await expect(restore.restoreSelectedBudgetPartition({ stage, bundle: stagedBundle, manifest }, keyA)).rejects.toThrow('synthetic copy failure');
    expect(await readFile(join(root, 'app', 'budgets', keyA, 'statement-inbox.json'))).toEqual(before);
    expect(await readInbox(keyB)).toEqual(inbox);
  });

  it('rejects tampering and missing files before restore', async () => {
    const { bundle, validate } = await setup();
    const path = join(bundle, 'personal-budget-state', 'budgets', keyA, 'statement-inbox.json');
    await writeFile(path, JSON.stringify({ ...inbox, entries: [] }));
    await expect(validate()).rejects.toThrow(/integrity/i);
    await rm(path);
    await expect(validate()).rejects.toThrow();
  });

  it('rejects malformed metadata even with a matching manifest digest', async () => {
    const { bundle, manifest, validate } = await setup();
    const path = join(bundle, 'personal-budget-state', 'budgets', keyA, 'statement-inbox.json');
    const invalid = JSON.stringify({ ...inbox, entries: [{ ...inbox.entries[0], folder: '/private' }] });
    await writeFile(path, invalid);
    Object.assign(manifest.personalBudgetState.budgets![0]!.files[0]!, {
      sizeBytes: Buffer.byteLength(invalid), sha256: createHash('sha256').update(invalid).digest('hex'),
    });
    await expect(validate()).rejects.toThrow(/unsupported metadata/i);
  });

  it('rejects duplicate IDs during backup and restore validation even with matching checksums', async () => {
    const { appDataDir, root, bundle, manifest, validate, dependencies, readInbox } = await setup();
    const duplicate = JSON.stringify({ ...inbox, entries: [inbox.entries[0], inbox.entries[0]] });
    const source = join(appDataDir, 'budgets', keyA, 'statement-inbox.json');
    await writeFile(source, duplicate);
    await expect(buildBudgetStateSnapshot(join(root, 'duplicate-backup'), dependencies)).rejects.toThrow(/invalid|unsupported/i);
    await writeFile(source, JSON.stringify(inbox));
    const path = join(bundle, 'personal-budget-state', 'budgets', keyA, 'statement-inbox.json');
    await writeFile(path, duplicate);
    Object.assign(manifest.personalBudgetState.budgets![0]!.files[0]!, {
      sizeBytes: Buffer.byteLength(duplicate), sha256: createHash('sha256').update(duplicate).digest('hex'),
    });
    await expect(validate()).rejects.toThrow(/invalid|unsupported/i);
    expect(await readInbox(keyA)).toEqual(inbox);
  });

  it('rejects corruption, unsupported private data and excessive limits', async () => {
    for (const invalid of [
      null, {}, { ...inbox, version: 2 }, { ...inbox, salt: 'bad' }, { ...inbox, entries: [null] },
      { ...inbox, entries: [{ status: 'new' }] },
      { ...inbox, entries: [{ ...inbox.entries[0], path: '/private' }] },
      { ...inbox, entries: [{ ...inbox.entries[0], content: 'extract' }] },
      { ...inbox, entries: [{ ...inbox.entries[0], name: '/private/statement.csv' }] },
      { ...inbox, entries: [{ ...inbox.entries[0], name: 'private\\statement.csv' }] },
      { ...inbox, entries: [{ ...inbox.entries[0], id: 'bad' }] },
      { ...inbox, entries: [{ ...inbox.entries[0], digest: 'bad' }] },
      { ...inbox, entries: [{ ...inbox.entries[0], size: 350_001 }] },
      { ...inbox, entries: [{ ...inbox.entries[0], status: 'pending' }] },
      { ...inbox, entries: [{ ...inbox.entries[0], previewHash: 'bad' }] },
      { ...inbox, entries: Array(MAX_STATEMENT_INBOX_ENTRIES + 1).fill(inbox.entries[0]) },
    ]) expect(() => validateStatementInbox(invalid)).toThrow();
    expect(migrateStatementInboxForRestore(inbox)).toEqual(reviewed);
    const { manifest, validate } = await setup();
    const file = manifest.personalBudgetState.budgets![0]!.files[0]!;
    Object.assign(file, { sizeBytes: MAX_STATE_FILE_BYTES + 1 });
    await expect(validate()).rejects.toThrow();
  });

  it('moves every non-imported status to review without losing identity or metadata', () => {
    for (const status of ['new', 'validating', 'prepared', 'review', 'partial', 'unknown', 'confirmed']) {
      const state = { ...inbox, entries: [{ ...inbox.entries[0], status }] };
      expect(migrateStatementInboxForRestore(state)).toEqual({
        ...inbox, entries: [{ ...entry, status: 'review', needsReview: true }],
      });
    }
  });

  it('rejects malformed or oversized source state before producing a backup', async () => {
    const { appDataDir, root, dependencies } = await setup();
    const path = join(appDataDir, 'budgets', keyA, 'statement-inbox.json');
    await writeFile(path, '{broken');
    await expect(buildBudgetStateSnapshot(join(root, 'invalid'), dependencies)).rejects.toThrow();
    await writeFile(path, Buffer.alloc(MAX_STATE_FILE_BYTES + 1, 0x20));
    await expect(buildBudgetStateSnapshot(join(root, 'oversized'), dependencies)).rejects.toThrow(/oversized/);
  });

  it('backs up historical and budget stores larger than the inbox limit', async () => {
    const { appDataDir, root, dependencies } = await setup();
    const contents = '{"padding":"' + 'x'.repeat(MAX_STATE_FILE_BYTES) + '"}';
    await writeFile(join(dependencies.legacyDataDir, 'planning-data.json'), contents);
    await writeFile(join(appDataDir, 'budgets', keyA, 'planning-data.json'), contents);
    const bundle = join(root, 'large-backup', 'personal-budget-state');
    const state = await buildBudgetStateSnapshot(bundle, dependencies);
    const manifest: BackupManifest = {
      format: 'personal-budget-backup', schemaVersion: 3, createdAt: '2026-11-01T00:00:00Z',
      actualServerData: { root: 'actual-server-data' }, personalBudgetState: state, exclusions: [],
    };
    const expectedSize = Buffer.byteLength(contents);
    const expectedHash = createHash('sha256').update(contents).digest('hex');
    for (const [directory, files] of [
      ['legacy', state.legacy!.files],
      ['budgets/' + keyA, state.budgets![0]!.files],
    ] as const) {
      expect(files.find((file) => file.name === 'planning-data.json')).toEqual({
        name: 'planning-data.json', sizeBytes: expectedSize, sha256: expectedHash,
      });
      expect(await dependencies.checksumFile(join(bundle, directory, 'planning-data.json'))).toBe(expectedHash);
    }
    await validateBudgetStateSnapshot(bundle, manifest, dependencies);
  });

  it('accepts old v3 snapshots without inbox and does not invent state', async () => {
    const { appDataDir, dependencies, root, restore, readInbox } = await setup();
    await rm(join(appDataDir, 'budgets', keyA, 'statement-inbox.json'));
    await rm(join(appDataDir, 'budgets', keyB, 'statement-inbox.json'));
    const bundle = join(root, 'old');
    const state = await buildBudgetStateSnapshot(join(bundle, 'personal-budget-state'), dependencies);
    const manifest: BackupManifest = {
      format: 'personal-budget-backup', schemaVersion: 3, createdAt: '2026-11-01T00:00:00Z',
      actualServerData: { root: 'actual-server-data' }, personalBudgetState: state, exclusions: [],
    };
    await validateBudgetStateSnapshot(join(bundle, 'personal-budget-state'), manifest, dependencies);
    await restore.installAppState(bundle, manifest);
    await expect(readInbox(keyA)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('validates and restores a historical v1 file larger than the inbox limit', async () => {
    const { root, dependencies, restore } = await setup();
    const bundle = join(root, 'v1');
    const stateDirectory = join(bundle, 'personal-budget-state');
    await mkdir(stateDirectory, { recursive: true });
    const contents = '{"padding":"' + 'x'.repeat(MAX_STATE_FILE_BYTES) + '"}';
    await writeFile(join(stateDirectory, 'planning-data.json'), contents);
    const manifest: BackupManifest = {
      format: 'personal-budget-backup', schemaVersion: 1, createdAt: '2026-11-01T00:00:00Z',
      actualServerData: { root: 'actual-server-data' },
      personalBudgetState: {
        root: 'personal-budget-state',
        files: [{ name: 'planning-data.json', sizeBytes: Buffer.byteLength(contents), sha256: createHash('sha256').update(contents).digest('hex') }],
      },
      exclusions: [],
    };
    await validateBudgetStateSnapshot(stateDirectory, manifest, dependencies);
    await rm(join(dependencies.appDataDir, 'budgets'), { recursive: true });
    await restore.installAppState(bundle, manifest);
    expect(await readFile(join(dependencies.legacyDataDir, 'planning-data.json'), 'utf8')).toBe(contents);
  });
});
