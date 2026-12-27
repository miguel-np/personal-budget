import { lstat, mkdir, mkdtemp, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { backupExpiresAt } from '@personal-budget/app-config';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { manageBackupRetention } from '../../../scripts/backup-retention.js';

const supported = process.platform === 'linux' && Boolean(process.getuid?.()) && Boolean(process.getgid?.());
const roots: string[] = [];
const archive = (day: string) => 'personal-budget-202612' + day + 'T123456Z-12345678-1234-4234-8234-123456789abc.tar.gz.enc';
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pb-backup-retention-'));
  roots.push(root);
  const hardened = join(root, '.local', 'hardened');
  const backups = join(hardened, 'backups');
  await mkdir(backups, { recursive: true, mode: 0o700 });
  const put = (name: string) => writeFile(join(backups, name), 'synthetic', { mode: 0o600 });
  const pair = async (label: string) => { await put(label); await put(label + '.sha256'); };
  const key = join(hardened, 'backup-key.bin');
  await writeFile(key, Buffer.alloc(32), { mode: 0o600 });
  return { root, backups, put, pair, key };
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

test.skipIf(!supported)('expires each canonical copy at 15 days from creation even when copied or touched recently', async () => {
  const {root, backups, put, pair, key} = await fixture();
  const expired = archive('01');
  const valid = archive('02');
  const expiry = backupExpiresAt(expired)!;
  await pair(expired);
  await pair(valid);
  await put('outside-retention.tar.gz.enc');
  await utimes(join(backups, expired), new Date(expiry), new Date(expiry));
  const sweep = (now: number) => withActualRuntimeLockLease(root, lease => manageBackupRetention(root, lease, undefined, now));
  await sweep(expiry - 1);
  expect(await readdir(backups)).toHaveLength(5);
  await sweep(expiry);
  expect((await readdir(backups)).sort()).toEqual(['outside-retention.tar.gz.enc', valid, valid + '.sha256'].sort());
  expect((await lstat(key)).size).toBe(32);
});

test.skipIf(!supported)('deletes only the reviewed manual selection and resumes an interrupted pair deletion', async () => {
  const {root, backups, pair, put} = await fixture();
  const manual = archive('01');
  const interrupted = archive('02');
  const orphan = archive('03') + '.sha256';
  await pair(manual);
  await pair(interrupted);
  await put(orphan);
  await rename(join(backups, interrupted), join(backups, interrupted + '.deleting'));
  const info = await lstat(join(backups, manual));
  const selection = { label: manual, sizeBytes: info.size, modifiedAt: info.mtime.toISOString() };
  const remove = (sizeBytes: number) => withActualRuntimeLockLease(root, lease => manageBackupRetention(root, lease, {...selection, sizeBytes}));
  await expect(remove(info.size + 1)).rejects.toThrow();
  expect(await readdir(backups)).toContain(manual);
  await remove(info.size);
  await withActualRuntimeLockLease(root, lease => manageBackupRetention(root, lease, undefined, 0));
  expect(await readdir(backups)).toEqual([orphan]);
});

test.skipIf(!supported)('preserves unsafe pairs and continues expiration of other copies', async () => {
  const {root, backups, key, put, pair} = await fixture();
  const unsafe = archive('01');
  const expired = archive('02');
  await put(unsafe);
  await symlink(key, join(backups, unsafe + '.sha256'));
  await pair(expired);
  await expect(withActualRuntimeLockLease(root, lease => manageBackupRetention(root, lease, undefined, Date.UTC(2027, 0, 1)))).rejects.toThrow();
  expect((await readdir(backups)).sort()).toEqual([unsafe, unsafe + '.sha256']);
  expect((await lstat(key)).size).toBe(32);
});
