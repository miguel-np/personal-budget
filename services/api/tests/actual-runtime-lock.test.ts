import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertActualRuntimeLockHeld, withActualRuntimeLock, withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';

const roots: string[] = [];
async function fixture(): Promise<{ root: string; lock: string; hardened: string }> {
  const root = await mkdtemp(join(tmpdir(), 'personal-budget-runtime-lock-'));
  roots.push(root);
  await mkdir(join(root, '.local'), { mode: 0o700 });
  const hardened = join(root, '.local', 'hardened');
  await mkdir(hardened, { mode: 0o700 });
  return { root, hardened, lock: join(hardened, '.runtime-operation.lock') };
}
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe.skipIf(process.platform === 'win32')('exclusive hardened runtime operation lock', () => {
  it('rejects contention, keeps owner-only mode and releases after success', async () => {
    const { root, lock } = await fixture();
    let markEntered!: () => void;
    let releaseFirst!: () => void;
    const entered = new Promise<void>((resolve) => { markEntered = resolve; });
    const release = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const first = withActualRuntimeLock(root, async () => {
      markEntered();
      await release;
      return 'finished';
    });
    try {
      await Promise.race([entered, first.then(() => { throw new Error('Lock operation ended too early.'); })]);
      expect((await lstat(lock)).mode & 0o777).toBe(0o600);
      await expect(withActualRuntimeLock(root, async () => { throw new Error('must not execute'); }))
        .rejects.toThrow(/runtime operation lock already exists/i);
    } finally { releaseFirst(); }
    await expect(first).resolves.toBe('finished');
    await expect(lstat(lock)).rejects.toThrow(/ENOENT/);
  });
  it('preserves the original no-argument callback and excludes the lease variant too', async () => {
    const { root } = await fixture();
    await withActualRuntimeLock(root, async (...args: unknown[]) => {
      expect(args).toEqual([]);
      await expect(withActualRuntimeLockLease(root, async () => { throw new Error('must not execute'); }))
        .rejects.toThrow(/runtime operation lock already exists/i);
    });
  });
  it('does not mint a lease for a noncanonical root alias', async () => {
    const { root, lock } = await fixture();
    await expect(withActualRuntimeLockLease(root + '/.', async () => { throw new Error('must not execute'); }))
      .rejects.toThrow(/canonical runtime root/i);
    await expect(lstat(lock)).rejects.toThrow(/ENOENT/);
  });
  it('issues only an exact live same-root lease while excluding all competing operations', async () => {
    const { root } = await fixture();
    const other = await fixture();
    let escaped: unknown;
    await withActualRuntimeLockLease(root, async (lease) => {
      escaped = lease;
      await expect(assertActualRuntimeLockHeld(root, lease)).resolves.toBeUndefined();
      await expect(assertActualRuntimeLockHeld(root, {})).rejects.toThrow(/live.*lease/i);
      await expect(assertActualRuntimeLockHeld(root, { ...lease })).rejects.toThrow(/live.*lease/i);
      await expect(assertActualRuntimeLockHeld(other.root, lease)).rejects.toThrow(/live.*lease/i);
      await expect(assertActualRuntimeLockHeld(root + '/.', lease)).rejects.toThrow(/live.*lease/i);
      await expect(withActualRuntimeLock(root, async () => { throw new Error('must not execute'); }))
        .rejects.toThrow(/runtime operation lock already exists/i);
      await withActualRuntimeLockLease(other.root, async (otherLease) => {
        await expect(assertActualRuntimeLockHeld(other.root, otherLease)).resolves.toBeUndefined();
        await expect(assertActualRuntimeLockHeld(root, otherLease)).rejects.toThrow(/live.*lease/i);
      });
    });
    await expect(assertActualRuntimeLockHeld(root, escaped)).rejects.toThrow(/live.*lease/i);
    await withActualRuntimeLockLease(root, async (freshLease) => {
      await expect(assertActualRuntimeLockHeld(root, escaped)).rejects.toThrow(/live.*lease/i);
      await expect(assertActualRuntimeLockHeld(root, freshLease)).resolves.toBeUndefined();
    });
  });
  it('invalidates an escaped lease even when its operation throws', async () => {
    const { root } = await fixture();
    let escaped: unknown;
    await expect(withActualRuntimeLockLease(root, async (lease) => {
      escaped = lease;
      await assertActualRuntimeLockHeld(root, lease);
      throw new Error('synthetic operation failure');
    })).rejects.toThrow(/synthetic operation failure/);
    await expect(assertActualRuntimeLockHeld(root, escaped)).rejects.toThrow(/live.*lease/i);
  });
  it('rejects a changed owner-only marker before privileged work and preserves a replacement inode', async () => {
    const { root, lock } = await fixture();
    let escaped: unknown;
    await expect(withActualRuntimeLockLease(root, async (lease) => {
      escaped = lease;
      await chmod(lock, 0o644);
      await expect(assertActualRuntimeLockHeld(root, lease)).rejects.toThrow(/lock identity changed/i);
      await chmod(lock, 0o600);
      await assertActualRuntimeLockHeld(root, lease);
      await rename(lock, lock + '.preserved');
      await writeFile(lock, 'synthetic replacement', { mode: 0o600 });
      await expect(assertActualRuntimeLockHeld(root, lease)).rejects.toThrow(/lock identity changed/i);
    })).rejects.toThrow(/lock identity changed/i);
    await expect(assertActualRuntimeLockHeld(root, escaped)).rejects.toThrow(/live.*lease/i);
    expect(await readFile(lock, 'utf8')).toBe('synthetic replacement');
    expect(await lstat(lock + '.preserved')).toBeDefined();
  });
  it('never removes a stale crash marker or starts its operation', async () => {
    const { root, lock } = await fixture();
    await writeFile(lock, 'synthetic stale marker', { mode: 0o600 });
    await expect(withActualRuntimeLock(root, async () => { throw new Error('must not execute'); }))
      .rejects.toThrow(/stale|already exists/i);
    expect(await readFile(lock, 'utf8')).toBe('synthetic stale marker');
  });
  it('preserves a replacement lock rather than unlinking a different inode', async () => {
    const { root, lock } = await fixture();
    await expect(withActualRuntimeLock(root, async () => {
      await rename(lock, lock + '.preserved');
      await writeFile(lock, 'replacement marker', { mode: 0o600 });
    })).rejects.toThrow(/lock identity changed/i);
    expect(await readFile(lock, 'utf8')).toBe('replacement marker');
    expect(await lstat(lock + '.preserved')).toBeDefined();
  });
  it('releases its own lock after the operation fails and preserves the original error', async () => {
    const { root, lock } = await fixture();
    await expect(withActualRuntimeLock(root, async () => { throw new Error('synthetic failure'); }))
      .rejects.toThrow(/synthetic failure/);
    await expect(lstat(lock)).rejects.toThrow(/ENOENT/);
  });
  it('rejects a writable lock parent before creating a marker', async () => {
    const { root, hardened, lock } = await fixture();
    await chmod(hardened, 0o777);
    await expect(withActualRuntimeLock(root, async () => { throw new Error('must not execute'); }))
      .rejects.toThrow(/unsafe runtime lock directory/i);
    await expect(lstat(lock)).rejects.toThrow(/ENOENT/);
  });
});
