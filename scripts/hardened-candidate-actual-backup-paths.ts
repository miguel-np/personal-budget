import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';

export function requireActualDataDirectory(path: string | undefined): string {
  if (!path?.trim()) throw new Error('ACTUAL_SERVER_DATA_DIR must be configured explicitly for a full hardened Actual backup or restore. Existing data was not touched.');
  return path;
}

async function safeExistingParent(path: string, optional: boolean): Promise<boolean> {
  const info = await lstat(path).catch((error: unknown) => {
    if (optional && error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (info === null) return false;
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Restore staging directory is unsafe.');
  return true;
}

export async function selectRestoreStagingParent(
  archive: string,
  appDataDirectory: string,
  actualDataDirectory?: string,
): Promise<string> {
  if (actualDataDirectory !== undefined) {
    const parent = dirname(actualDataDirectory);
    await safeExistingParent(parent, false);
    return parent;
  }
  const appParent = dirname(appDataDirectory);
  if (await safeExistingParent(appParent, true)) return appParent;
  const archiveParent = dirname(archive);
  await safeExistingParent(archiveParent, false);
  return archiveParent;
}
