import { constants, type Stats } from 'node:fs';
import { lstat, open, opendir, realpath, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const MAX_SCAN = 2_000;
const MAX_DISPLAY = 100;
const ARCHIVE = /^personal-budget-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tar\.gz\.enc$/u;

export interface BackupInventoryEntry {
  readonly label: string;
  readonly sizeBytes: number;
  readonly modifiedAt: string;
  readonly checksum: 'present' | 'missing' | 'unsafe';
  readonly verification: 'not_verified';
}
export interface BackupInventory {
  readonly availability: 'available' | 'unavailable';
  readonly complete: boolean;
  readonly totalRecognized: number | null;
  readonly otherCandidateCount: number | null;
  readonly entries: readonly BackupInventoryEntry[];
  readonly key: 'present_structurally' | 'missing' | 'unsafe' | 'unknown';
  readonly operation: 'not_available_from_web';
}
export type BackupInventoryReader = () => Promise<BackupInventory>;

export function unavailableBackupInventory(): BackupInventory {
  return { availability: 'unavailable', complete: false, totalRecognized: null, otherCandidateCount: null, entries: [], key: 'unknown', operation: 'not_available_from_web' };
}

function canonicalArchive(name: string): boolean {
  const match = ARCHIVE.exec(name);
  if (!match) return false;
  const stamp = match[1] + '-' + match[2] + '-' + match[3] + 'T' + match[4] + ':' + match[5] + ':' + match[6] + '.000Z';
  const date = new Date(stamp);
  return Number.isFinite(date.getTime()) && date.toISOString() === stamp;
}

function own(info: Stats, mask: number): boolean {
  return info.uid === process.getuid?.() && info.gid === process.getgid?.() && (info.mode & mask) === 0;
}
function sameStat(a: Stats | null, b: Stats | null): boolean {
  if (a === null || b === null) return a === b;
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.uid === b.uid && a.gid === b.gid &&
    a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}
async function metadata(path: string): Promise<Stats | null> {
  try { return await lstat(path); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}
function privateFile(info: Stats | null): info is Stats {
  return Boolean(info?.isFile() && own(info, 0o077) && (info.mode & 0o400) !== 0 && info.nlink === 1 && Number.isSafeInteger(info.size) && info.size > 0);
}

interface DirectoryAnchor {
  readonly path: string;
  readonly handle: FileHandle;
  readonly info: Stats;
}
function fdPath(handle: FileHandle): string {
  return '/proc/self/fd/' + handle.fd;
}

async function anchorDirectory(path: string, canonical: string, mask: number): Promise<DirectoryAnchor> {
  const before = await lstat(path);
  if (!before.isDirectory() || !own(before, mask) || await realpath(path) !== canonical) throw new Error('Unprotected directory.');
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!sameStat(before, info) || await realpath(fdPath(handle)) !== canonical) throw new Error('Directory changed.');
    return { path: canonical, handle, info };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
async function verifyAnchor(anchor: DirectoryAnchor): Promise<void> {
  if (!sameStat(anchor.info, await anchor.handle.stat()) ||
      !sameStat(anchor.info, await metadata(anchor.path)) ||
      await realpath(fdPath(anchor.handle)) !== anchor.path ||
      await realpath(anchor.path) !== anchor.path) throw new Error('Directory changed.');
}

interface CheckedMetadata { readonly path: string; readonly info: Stats | null }
async function checkedStat(path: string, checked: CheckedMetadata[]): Promise<Stats | null> {
  const info = await metadata(path);
  checked.push({ path, info });
  return info;
}

async function listNames(directory: string): Promise<{ names: Set<string>; scannedAll: boolean }> {
  const names = new Set<string>();
  const dir = await opendir(directory, { bufferSize: 1 });
  try {
    while (names.size < MAX_SCAN) {
      const item = await dir.read();
      if (!item) return { names, scannedAll: true };
      if (names.has(item.name)) throw new Error('Directory entries changed.');
      names.add(item.name);
    }
    return { names, scannedAll: await dir.read() === null };
  } finally { await dir.close(); }
}

function sidecarState(info: Stats | null): BackupInventoryEntry['checksum'] {
  if (!info) return 'missing';
  return privateFile(info) && info.size <= 4096 ? 'present' : 'unsafe';
}
function keyState(info: Stats | null): BackupInventory['key'] {
  if (!info) return 'missing';
  return privateFile(info) && info.size === 32 ? 'present_structurally' : 'unsafe';
}

async function archiveEntry(directory: string, label: string, checked: CheckedMetadata[]): Promise<BackupInventoryEntry | null> {
  const info = await checkedStat(join(directory, label), checked);
  if (!privateFile(info) || !Number.isFinite(info.mtime.getTime())) return null;
  const modifiedAt = info.mtime.toISOString();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(modifiedAt)) return null;
  const checksum = sidecarState(await checkedStat(join(directory, label + '.sha256'), checked));
  return { label, sizeBytes: info.size, modifiedAt, checksum, verification: 'not_verified' };
}

async function scanDirectory(directory: string, keyPath: string, checked: CheckedMetadata[]): Promise<BackupInventory> {
  const { names, scannedAll } = await listNames(directory);
  const entries: BackupInventoryEntry[] = [];
  let other = 0;
  let incompleteCount = !scannedAll;
  for (const name of names) {
    if (canonicalArchive(name)) {
      const entry = await archiveEntry(directory, name, checked);
      if (entry) entries.push(entry);
      else incompleteCount = true;
    } else if (name.endsWith('.tar.gz.enc')) other++;
    else if (name.endsWith('.sha256') && canonicalArchive(name.slice(0, -7)) && !names.has(name.slice(0, -7))) incompleteCount = true;
  }
  const key = keyState(await checkedStat(keyPath, checked));
  const complete = !incompleteCount && entries.length <= MAX_DISPLAY && key !== 'unsafe' && entries.every(entry => entry.checksum !== 'unsafe');
  entries.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || a.label.localeCompare(b.label));
  return {
    availability: 'available', complete, totalRecognized: incompleteCount ? null : entries.length,
    otherCandidateCount: scannedAll ? other : null, entries: entries.slice(0, MAX_DISPLAY), key,
    operation: 'not_available_from_web',
  };
}

/** Metadata-only reader of the fixed approved layout. Never open archive, checksum or key files. */
export async function readBackupInventory(root: string, afterScan?: () => Promise<void>): Promise<BackupInventory> {
  const anchors: DirectoryAnchor[] = [];
  try {
    if (process.platform !== 'linux' || !isAbsolute(root) || !process.getuid?.() || !process.getgid?.()) return unavailableBackupInventory();
    const rootAnchor = await anchorDirectory(root, root, 0o022);
    anchors.push(rootAnchor);
    const local = await anchorDirectory(join(fdPath(rootAnchor.handle), '.local'), join(root, '.local'), 0o077);
    anchors.push(local);
    const hardened = await anchorDirectory(join(fdPath(local.handle), 'hardened'), join(root, '.local', 'hardened'), 0o077);
    anchors.push(hardened);
    const backups = await anchorDirectory(join(fdPath(hardened.handle), 'backups'), join(hardened.path, 'backups'), 0o077);
    anchors.push(backups);
    const checked: CheckedMetadata[] = [];
    const result = await scanDirectory(fdPath(backups.handle), join(fdPath(hardened.handle), 'backup-key.bin'), checked);
    // Synthetic test seam only. Production invokes with the fixed root and no callback.
    await afterScan?.();
    for (const entry of checked) if (!sameStat(entry.info, await metadata(entry.path))) throw new Error('File metadata changed.');
    for (const anchor of anchors) await verifyAnchor(anchor);
    return result;
  } catch {
    return unavailableBackupInventory();
  } finally {
    for (const anchor of anchors.reverse()) await anchor.handle.close().catch(() => undefined);
  }
}
