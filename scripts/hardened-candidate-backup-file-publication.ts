import { link, lstat, unlink } from 'node:fs/promises';

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

async function removeOwnSidecar(staged: string, published: string): Promise<void> {
  const [source, target] = await Promise.all([
    lstat(staged, { bigint: true }).catch(() => null),
    lstat(published, { bigint: true }).catch(() => null),
  ]);
  if (source?.isFile() && target?.isFile() && source.ino !== 0n &&
      source.ino === target.ino && source.dev === target.dev) {
    await unlink(published).catch(() => undefined);
  }
}

export async function publishVerifiedBackup(stagedArchive: string, archive: string): Promise<void> {
  const stagedSidecar = stagedArchive + '.sha256';
  const publishedSidecar = archive + '.sha256';
  if (await exists(archive)) throw new Error('The backup archive already exists; no files were replaced.');
  // Both links are exclusive. Publish the checksum first so no new archive appears without it.
  await link(stagedSidecar, publishedSidecar);
  try {
    await link(stagedArchive, archive);
  } catch (error) {
    await removeOwnSidecar(stagedSidecar, publishedSidecar);
    throw error;
  }
}
