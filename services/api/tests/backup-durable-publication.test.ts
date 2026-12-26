import { createHash } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { assertDurableBackupPair, publishDurableBackupPair } from '../../../scripts/backup-durable-publication.js';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, open: vi.fn(actual.open), link: vi.fn(actual.link) };
});
const actual = await vi.importActual<typeof FsPromises>('node:fs/promises');

const archiveName = 'personal-budget-20261226T120000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c01.tar.gz.enc';
const synthetic = 'synthetic ciphertext only; no actual budget or key';
const digest = createHash('sha256').update(synthetic).digest('hex');
const sidecarContents = checksumSidecarContents(archiveName, digest);
const roots: string[] = [];
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pb-durable-publication-'));
  roots.push(root);
  const backups = join(root, '.local', 'hardened', 'backups');
  await mkdir(backups, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(backups, '.backup-stage-'));
  const staged = join(stage, archiveName), target = join(backups, archiveName);
  await writeFile(staged, synthetic, { mode: 0o600 });
  await writeFile(staged + '.sha256', sidecarContents, { mode: 0o600 });
  await writeFile(join(stage, 'unrelated.synthetic'), 'untouched', { mode: 0o600 });
  return { root, backups, stage, staged, target, request: { stageName: basename(stage), archiveName, expectedDigest: digest } };
}
const syncEvents: string[] = [];
type SyncFault = (label: string, call: number) => Promise<void>;
function observeSync(f: Fixture, fault?: SyncFault) {
  const counts = new Map<string, number>();
  vi.mocked(open).mockImplementation(async (...args) => {
    const handle = await actual.open(...args);
    const path = String(args[0]);
    const label = path === f.backups || path.endsWith('/backups') ? 'directory' : path.endsWith(archiveName + '.sha256') ? 'sidecar' :
      path.endsWith(archiveName) ? 'archive' : null;
    if (label) {
      const sync = handle.sync.bind(handle);
      vi.spyOn(handle, 'sync').mockImplementation(async () => {
        syncEvents.push(label);
        const call = (counts.get(label) ?? 0) + 1;
        counts.set(label, call);
        await fault?.(label, call);
        await sync();
      });
    }
    return handle;
  });
}
beforeEach(() => {
  syncEvents.length = 0;
  vi.mocked(open).mockImplementation(actual.open);
  vi.mocked(link).mockImplementation(actual.link);
  vi.mocked(link).mockClear();
});
afterEach(async () => {
  vi.mocked(open).mockReset();
  vi.mocked(link).mockReset();
  vi.mocked(open).mockImplementation(actual.open);
  vi.mocked(link).mockImplementation(actual.link);
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function absent(path: string) { await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' }); }
async function unchanged(f: Fixture) {
  expect(await readFile(f.staged, 'utf8')).toBe(synthetic);
  expect(await readFile(f.staged + '.sha256', 'utf8')).toBe(sidecarContents);
  expect(await readFile(join(f.stage, 'unrelated.synthetic'), 'utf8')).toBe('untouched');
}
async function publish(f: Fixture) {
  return withActualRuntimeLockLease(f.root, lease => publishDurableBackupPair(f.root, lease, f.request));
}

describe.skipIf(process.platform !== 'linux')('private durable backup pair under the live runtime lock', () => {
  it('syncs exact ciphertext and canonical sidecar before exclusive publication, verifies their identities and syncs the destination directory', async () => {
    const f = await fixture();
    observeSync(f);
    await expect(publish(f)).resolves.toEqual({
      kind: 'durable-pair', archiveName, digest, sizeBytes: Buffer.byteLength(synthetic),
    });
    expect(syncEvents[0]).toBe('archive');
    expect(syncEvents[1]).toBe('sidecar');
    expect(syncEvents.at(-1)).toBe('directory');
    expect(await readFile(f.target, 'utf8')).toBe(synthetic);
    expect(await readFile(f.target + '.sha256', 'utf8')).toBe(sidecarContents);
    for (const suffix of ['', '.sha256']) {
      const [source, target] = await Promise.all([lstat(f.staged + suffix), lstat(f.target + suffix)]);
      expect([target.dev, target.ino, target.size, target.nlink]).toEqual([source.dev, source.ino, source.size, 2]);
    }
    await unchanged(f);
  });

  it('recognizes only its actual same-lease publication capability and rechecks durable identity/content', async () => {
    const f = await fixture(), other = await fixture();
    let escaped: unknown, escapedLease: unknown;
    await withActualRuntimeLockLease(f.root, async lease => {
      const pair = await publishDurableBackupPair(f.root, lease, f.request);
      escaped = pair; escapedLease = lease;
      await expect(assertDurableBackupPair(f.root, lease, pair)).resolves.toEqual(pair);
      await expect(assertDurableBackupPair(f.root, lease, { ...pair })).rejects.toThrow();
      await withActualRuntimeLockLease(other.root, async otherLease => {
        await expect(assertDurableBackupPair(other.root, otherLease, pair)).rejects.toThrow();
      });
      await writeFile(f.target, 'changed synthetic pair');
      await expect(assertDurableBackupPair(f.root, lease, pair)).rejects.toThrow();
    });
    await expect(assertDurableBackupPair(f.root, escapedLease, escaped)).rejects.toThrow();
    await withActualRuntimeLockLease(f.root, async freshLease => {
      await expect(assertDurableBackupPair(f.root, freshLease, escaped)).rejects.toThrow();
    });
    expect(await readFile(f.target, 'utf8')).toBe('changed synthetic pair');
  });

  it('does not consume a fake, copied, foreign or expired lease, and will not replay a live one', async () => {
    const f = await fixture(), other = await fixture();
    let escaped: unknown;
    await expect(publishDurableBackupPair(f.root, {}, f.request)).rejects.toThrow();
    await withActualRuntimeLockLease(other.root, async lease => {
      await expect(publishDurableBackupPair(f.root, lease, f.request)).rejects.toThrow();
    });
    await withActualRuntimeLockLease(f.root, async lease => {
      escaped = lease;
      await expect(publishDurableBackupPair(f.root, { ...lease }, f.request)).rejects.toThrow();
      expect(link).not.toHaveBeenCalled();
      await publishDurableBackupPair(f.root, lease, f.request);
      await expect(publishDurableBackupPair(f.root, lease, f.request)).rejects.toThrow();
      expect(link).toHaveBeenCalledTimes(2);
    });
    await expect(publishDurableBackupPair(f.root, escaped, f.request)).rejects.toThrow();
    await unchanged(f);
  });

  it.each([
    ['wrong digest', async (f: Fixture) => ({ ...f.request, expectedDigest: 'a'.repeat(64) })],
    ['noncanonical archive name', async (f: Fixture) => ({ ...f.request, archiveName: '../archive.tar.gz.enc' })],
    ['noncanonical stage', async (f: Fixture) => ({ ...f.request, stageName: '../stage' })],
    ['wrong sidecar filename', async (f: Fixture) => {
      await writeFile(f.staged + '.sha256', checksumSidecarContents('different.tar.gz.enc', digest));
      return f.request;
    }],
    ['wrong sidecar digest', async (f: Fixture) => {
      await writeFile(f.staged + '.sha256', checksumSidecarContents(archiveName, 'b'.repeat(64)));
      return f.request;
    }],
    ['symlinked staged archive', async (f: Fixture) => {
      await rename(f.staged, f.staged + '.preserved');
      await symlink(f.staged + '.preserved', f.staged);
      return f.request;
    }],
    ['stage directory symlink', async (f: Fixture) => {
      await rename(f.stage, f.stage + '.preserved');
      await symlink(f.stage + '.preserved', f.stage);
      return f.request;
    }],
    ['nonprivate hardened parent', async (f: Fixture) => {
      await chmod(join(f.root, '.local', 'hardened'), 0o755);
      return f.request;
    }],
    ['additional hard link to staged archive', async (f: Fixture) => {
      await actual.link(f.staged, f.staged + '.other-link');
      return f.request;
    }],
    ['nonprivate staged sidecar', async (f: Fixture) => {
      await chmod(f.staged + '.sha256', 0o644);
      return f.request;
    }],
  ] as const)('rejects %s without linking to the backup directory', async (_label, arrange) => {
    const f = await fixture();
    const candidate = await arrange(f);
    await expect(withActualRuntimeLockLease(f.root, lease => publishDurableBackupPair(f.root, lease, candidate))).rejects.toThrow();
    expect(link).not.toHaveBeenCalled();
    await absent(f.target);
    await absent(f.target + '.sha256');
  });

  it.each(['archive', 'sidecar'] as const)('keeps the staged pair and no published files if initial %s sync fails', async label => {
    const f = await fixture();
    observeSync(f, async (file, call) => { if (file === label && call === 1) throw new Error('synthetic fsync failure'); });
    await expect(publish(f)).rejects.toThrow();
    expect(link).not.toHaveBeenCalled();
    await absent(f.target);
    await absent(f.target + '.sha256');
    await unchanged(f);
  });

  it('does not replace prior archive or sidecar', async () => {
    const a = await fixture(), b = await fixture();
    await writeFile(a.target, 'prior archive', { mode: 0o600 });
    await writeFile(b.target + '.sha256', 'prior sidecar', { mode: 0o600 });
    await expect(publish(a)).rejects.toThrow();
    await expect(publish(b)).rejects.toThrow();
    expect(await readFile(a.target, 'utf8')).toBe('prior archive');
    expect(await readFile(b.target + '.sha256', 'utf8')).toBe('prior sidecar');
    await absent(a.target + '.sha256');
    await absent(b.target);
    await unchanged(a); await unchanged(b);
  });

  it('does not attempt the archive link after a sidecar link failure', async () => {
    const f = await fixture();
    vi.mocked(link).mockRejectedValueOnce(new Error('synthetic sidecar link failure'));
    await expect(publish(f)).rejects.toThrow();
    expect(link).toHaveBeenCalledTimes(1);
    await absent(f.target); await absent(f.target + '.sha256');
    await unchanged(f);
  });

  it('preserves an ambiguous sidecar publication without attempting an archive or replay', async () => {
    const f = await fixture();
    vi.mocked(link).mockImplementation(async (oldPath, newPath) => {
      await actual.link(oldPath, newPath);
      throw new Error('synthetic ambiguous sidecar link');
    });
    await withActualRuntimeLockLease(f.root, async lease => {
      await expect(publishDurableBackupPair(f.root, lease, f.request)).rejects.toThrow();
      await expect(publishDurableBackupPair(f.root, lease, f.request)).rejects.toThrow();
    });
    expect(link).toHaveBeenCalledTimes(1);
    expect(await readFile(f.target + '.sha256', 'utf8')).toBe(sidecarContents);
    await absent(f.target); await unchanged(f);
  });

  it('only removes its own sidecar when archive linking definitely fails, and syncs that cleanup', async () => {
    const f = await fixture();
    observeSync(f);
    vi.mocked(link).mockImplementation(async (oldPath, newPath) => {
      if (!String(newPath).endsWith('.sha256')) throw new Error('synthetic archive link failure');
      return actual.link(oldPath, newPath);
    });
    await expect(publish(f)).rejects.toThrow();
    await absent(f.target);
    await absent(f.target + '.sha256');
    expect(syncEvents.at(-1)).toBe('directory');
    await unchanged(f);
  });

  it('preserves a replacement sidecar rather than unlinking a foreign inode on archive link failure', async () => {
    const f = await fixture();
    vi.mocked(link).mockImplementation(async (oldPath, newPath) => {
      if (String(newPath).endsWith('.sha256')) return actual.link(oldPath, newPath);
      await unlink(f.target + '.sha256');
      await writeFile(f.target + '.sha256', 'foreign replacement', { mode: 0o600 });
      throw new Error('synthetic archive link failure');
    });
    await expect(publish(f)).rejects.toThrow();
    expect(await readFile(f.target + '.sha256', 'utf8')).toBe('foreign replacement');
    await absent(f.target);
    await unchanged(f);
  });

  it('preserves both files if an archive link may have succeeded before an error', async () => {
    const f = await fixture();
    vi.mocked(link).mockImplementation(async (oldPath, newPath) => {
      await actual.link(oldPath, newPath);
      if (!String(newPath).endsWith('.sha256')) throw new Error('synthetic ambiguous archive link');
    });
    await expect(publish(f)).rejects.toThrow();
    expect(await readFile(f.target, 'utf8')).toBe(synthetic);
    expect(await readFile(f.target + '.sha256', 'utf8')).toBe(sidecarContents);
    await unchanged(f);
  });

  it.each(['archive', 'sidecar'] as const)('preserves both linked files without a milestone if post-link %s sync fails', async file => {
    const f = await fixture();
    observeSync(f, async (label, call) => { if (label === file && call === 2) throw new Error('synthetic post-link sync failure'); });
    await expect(publish(f)).rejects.toThrow();
    expect(link).toHaveBeenCalledTimes(2);
    expect(await readFile(f.target, 'utf8')).toBe(synthetic);
    expect(await readFile(f.target + '.sha256', 'utf8')).toBe(sidecarContents);
    expect(syncEvents).not.toContain('directory');
  });

  it('preserves a published pair but never reports a milestone or replays after failed directory sync', async () => {
    const f = await fixture();
    observeSync(f, async label => { if (label === 'directory') throw new Error('synthetic directory fsync failure'); });
    await withActualRuntimeLockLease(f.root, async lease => {
      await expect(publishDurableBackupPair(f.root, lease, f.request)).rejects.toThrow();
      await expect(publishDurableBackupPair(f.root, lease, f.request)).rejects.toThrow();
      expect(link).toHaveBeenCalledTimes(2);
    });
    expect(await readFile(f.target, 'utf8')).toBe(synthetic);
    expect(await readFile(f.target + '.sha256', 'utf8')).toBe(sidecarContents);
    await unchanged(f);
  });

  it('does not certify publication into a replaced backup directory even after descriptor sync', async () => {
    const f = await fixture();
    const preservedDirectory = f.backups + '.preserved';
    observeSync(f, async label => {
      if (label === 'directory') {
        await rename(f.backups, preservedDirectory);
        await mkdir(f.backups, { mode: 0o700 });
        await writeFile(join(f.backups, 'foreign-marker'), 'untouched replacement', { mode: 0o600 });
      }
    });
    await expect(publish(f)).rejects.toThrow();
    expect(await readFile(join(preservedDirectory, archiveName), 'utf8')).toBe(synthetic);
    expect(await readFile(join(preservedDirectory, archiveName + '.sha256'), 'utf8')).toBe(sidecarContents);
    expect(await readFile(join(f.backups, 'foreign-marker'), 'utf8')).toBe('untouched replacement');
    await absent(f.target); await absent(f.target + '.sha256');
  });

  it('preserves a durable pair if the caller fails before a later journal milestone, with no overwrite on a fresh lease', async () => {
    const f = await fixture();
    await expect(withActualRuntimeLockLease(f.root, async lease => {
      await publishDurableBackupPair(f.root, lease, f.request);
      throw new Error('synthetic later journal failure');
    })).rejects.toThrow(/synthetic later journal failure/);
    await expect(publish(f)).rejects.toThrow();
    expect(link).toHaveBeenCalledTimes(2);
    expect(await readFile(f.target, 'utf8')).toBe(synthetic);
    expect(await readFile(f.target + '.sha256', 'utf8')).toBe(sidecarContents);
    await unchanged(f);
  });

  it('rejects a replaced staged path after syncing the original descriptor before publication', async () => {
    const f = await fixture();
    observeSync(f, async (label, call) => {
      if (label === 'archive' && call === 1) {
        await rename(f.staged, f.staged + '.preserved');
        await writeFile(f.staged, 'replacement staged data', { mode: 0o600 });
      }
    });
    await expect(publish(f)).rejects.toThrow();
    expect(link).not.toHaveBeenCalled();
    expect(await readFile(f.staged + '.preserved', 'utf8')).toBe(synthetic);
    expect(await readFile(f.staged, 'utf8')).toBe('replacement staged data');
    await absent(f.target); await absent(f.target + '.sha256');
  });

  it('cannot certify bytes changed after linking and leaves the pair for explicit recovery', async () => {
    const f = await fixture();
    vi.mocked(link).mockImplementation(async (oldPath, newPath) => {
      await actual.link(oldPath, newPath);
      if (!String(newPath).endsWith('.sha256')) await writeFile(f.staged, 'changed synthetic bytes');
    });
    await expect(publish(f)).rejects.toThrow();
    expect(await readFile(f.target, 'utf8')).toBe('changed synthetic bytes');
    expect(await readFile(f.target + '.sha256', 'utf8')).toBe(sidecarContents);
  });
});

it.skipIf(process.platform === 'linux')('durable publication is unavailable on unsupported platforms', async () => {
  await expect(publishDurableBackupPair('.', {}, { stageName:'unsafe', archiveName, expectedDigest:digest })).rejects.toThrow();
});
