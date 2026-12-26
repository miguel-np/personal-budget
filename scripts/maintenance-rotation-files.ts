import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { assertActualRuntimeLockHeld } from './actual-runtime-lock.mjs';

export const rotationUnavailable = () => new Error('Maintenance rotation unavailable. Preserve existing journal and backup files; do not retry.');
export const fdPath = (handle: FileHandle) => '/proc/self/fd/' + handle.fd;
export interface PrivateDirectory {
  readonly canonical: string;
  readonly handle: FileHandle;
  readonly info: BigIntStats;
}
export interface PrivateFile {
  readonly path: string;
  readonly handle: FileHandle;
  readonly info: BigIntStats;
}
export interface MaintenanceParents {
  readonly local: PrivateDirectory;
  readonly hardened: PrivateDirectory;
}

function supported(): boolean {
  return process.platform === 'linux' && typeof process.getuid === 'function' && typeof process.getgid === 'function';
}
function owned(info: BigIntStats): boolean {
  return supported() && info.uid === BigInt(process.getuid!()) && info.gid === BigInt(process.getgid!()) &&
    info.ino !== 0n && (info.mode & 0o077n) === 0n;
}
export function sameIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid && a.mode === b.mode;
}
export function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return sameIdentity(a, b) && a.size === b.size && a.nlink === b.nlink &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
function privateFile(info: BigIntStats, maxBytes: bigint): boolean {
  return info.isFile() && owned(info) && (info.mode & 0o777n) === 0o600n &&
    info.nlink === 1n && info.size > 0n && info.size <= maxBytes;
}
export async function metadata(path: string): Promise<BigIntStats | null> {
  try { return await lstat(path, { bigint: true }); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}
export async function privateDirectory(path: string, canonical: string, handles: FileHandle[]): Promise<PrivateDirectory> {
  const before = await lstat(path, { bigint: true });
  if (!before.isDirectory() || !owned(before) || (before.mode & 0o700n) !== 0o700n ||
      await realpath(path) !== canonical) throw rotationUnavailable();
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  handles.push(handle);
  const info = await handle.stat({ bigint: true });
  if (!sameIdentity(before, info) || await realpath(fdPath(handle)) !== canonical) throw rotationUnavailable();
  return { canonical, handle, info };
}
export async function verifyDirectory(anchor: PrivateDirectory): Promise<void> {
  const [path, descriptor] = await Promise.all([metadata(anchor.canonical), anchor.handle.stat({ bigint: true })]);
  if (!path || !sameIdentity(anchor.info, path) || !sameIdentity(anchor.info, descriptor) ||
      await realpath(anchor.canonical) !== anchor.canonical || await realpath(fdPath(anchor.handle)) !== anchor.canonical) throw rotationUnavailable();
}
export async function openMaintenanceParents(root: string, lease: unknown, handles: FileHandle[]): Promise<MaintenanceParents> {
  if (!supported()) throw rotationUnavailable();
  await assertActualRuntimeLockHeld(root, lease);
  const localPath = join(root, '.local');
  const local = await privateDirectory(localPath, localPath, handles);
  const hardenedPath = join(localPath, 'hardened');
  const hardened = await privateDirectory(join(fdPath(local.handle), 'hardened'), hardenedPath, handles);
  return { local, hardened };
}
export async function verifyRotationScope(root: string, lease: unknown, parents: MaintenanceParents, extra: readonly PrivateDirectory[] = []): Promise<void> {
  await assertActualRuntimeLockHeld(root, lease);
  for (const anchor of [parents.local, parents.hardened, ...extra]) await verifyDirectory(anchor);
}
export async function openPrivateFile(path: string, maxBytes: bigint, handles: FileHandle[]): Promise<PrivateFile> {
  const before = await lstat(path, { bigint: true });
  if (!privateFile(before, maxBytes)) throw rotationUnavailable();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  handles.push(handle);
  const info = await handle.stat({ bigint: true });
  if (!sameFile(before, info)) throw rotationUnavailable();
  return { path, handle, info };
}
export async function verifyPrivateFile(file: PrivateFile): Promise<void> {
  const [descriptor, path] = await Promise.all([file.handle.stat({ bigint: true }), metadata(file.path)]);
  if (!path || !sameFile(file.info, descriptor) || !sameFile(file.info, path)) throw rotationUnavailable();
}
export async function readPrivateBytes(file: PrivateFile): Promise<Buffer> {
  const bytes = Buffer.alloc(Number(file.info.size));
  const { bytesRead } = await file.handle.read(bytes, 0, bytes.length, 0);
  if (bytesRead !== bytes.length) throw rotationUnavailable();
  await verifyPrivateFile(file);
  return bytes;
}
export async function writeExclusivePrivateFile(path: string, bytes: Buffer): Promise<BigIntStats> {
  const handle = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    const info = await handle.stat({ bigint: true });
    if (!privateFile(info, BigInt(bytes.length)) || info.size !== BigInt(bytes.length)) throw rotationUnavailable();
    const actual = await readPrivateBytes({ path, handle, info });
    if (!actual.equals(bytes)) throw rotationUnavailable();
    return info;
  } finally { await handle.close(); }
}
export async function listBoundedNames(anchor: PrivateDirectory, max: number): Promise<string[]> {
  const names: string[] = [];
  const directory = await opendir(fdPath(anchor.handle), { bufferSize: 1 });
  try {
    while (names.length <= max) {
      const entry = await directory.read();
      if (!entry) return names.sort();
      names.push(entry.name);
    }
    throw rotationUnavailable();
  } finally { await directory.close(); }
}
export async function closeRotationHandles(handles: FileHandle[]): Promise<void> {
  const closed = await Promise.allSettled(handles.reverse().map(handle => handle.close()));
  if (closed.some(result => result.status === 'rejected')) throw rotationUnavailable();
}

/** No mutation or injected proof is usable against an installed budget. */
export async function assertSyntheticRotationRoot(root: string, lease: unknown): Promise<void> {
  if (!supported() || dirname(root) !== await realpath(tmpdir()) ||
      !/^pb-maintenance-rotation-[A-Za-z0-9]{6}$/u.test(basename(root))) throw rotationUnavailable();
  const handles: FileHandle[] = [];
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const marker = await openPrivateFile(join(fdPath(parents.hardened.handle), '.maintenance-rotation-fixture'), 128n, handles);
    if ((await readPrivateBytes(marker)).toString('utf8') !== 'personal-budget-synthetic-rotation-v1\n') throw rotationUnavailable();
    await verifyRotationScope(root, lease, parents);
  } finally { await closeRotationHandles(handles); }
}
