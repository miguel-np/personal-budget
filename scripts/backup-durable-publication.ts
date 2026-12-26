import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { link, lstat, open, readdir, realpath, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { assertActualRuntimeLockHeld } from './actual-runtime-lock.mjs';
import { checksumSidecarContents } from './backup-restore.js';

const archivePattern = /^personal-budget-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tar\.gz\.enc$/u;
const stagePattern = /^\.backup-stage-[A-Za-z0-9]{6}$/u;
const digestPattern = /^[0-9a-f]{64}$/u;
const attemptedLeases = new WeakSet<object>();
const durableEvidence = new WeakMap<object, PairEvidence>();

interface PublicationCandidate {
  readonly stageName: string;
  readonly archiveName: string;
  readonly expectedDigest: string;
}

/** Durable exact file pair only; not independent AES/manifest authentication. */
export interface DurableBackupPair {
  readonly kind: 'durable-pair';
  readonly archiveName: string;
  readonly digest: string;
  readonly sizeBytes: number;
}

interface PairEvidence {
  readonly root: string;
  readonly lease: object;
  readonly candidate: PublicationCandidate;
  readonly directories: readonly BigIntStats[];
  readonly archive: BigIntStats;
  readonly sidecar: BigIntStats;
}

interface DirectoryAnchor {
  readonly canonical: string;
  readonly handle: FileHandle;
  readonly info: BigIntStats;
}
interface FileAnchor {
  readonly path: string;
  readonly handle: FileHandle;
  readonly info: BigIntStats;
}

const unconfirmed = () => new Error('Durable backup publication could not be confirmed. Preserve the staged and published files.');
const fdPath = (handle: FileHandle) => '/proc/self/fd/' + handle.fd;

export function isCanonicalBackupArchiveName(name: string): boolean {
  const match = archivePattern.exec(name);
  if (!match) return false;
  const stamp = match[1] + '-' + match[2] + '-' + match[3] + 'T' + match[4] + ':' + match[5] + ':' + match[6] + '.000Z';
  const date = new Date(stamp);
  return Number.isFinite(date.getTime()) && date.toISOString() === stamp;
}

function parseCandidate(value: unknown): PublicationCandidate {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== 3) throw unconfirmed();
  const fields = Object.getOwnPropertyDescriptors(value);
  const stageName: unknown = fields.stageName?.value;
  const archiveName: unknown = fields.archiveName?.value;
  const expectedDigest: unknown = fields.expectedDigest?.value;
  if (typeof stageName !== 'string' || !stagePattern.test(stageName) ||
      typeof archiveName !== 'string' || !isCanonicalBackupArchiveName(archiveName) ||
      typeof expectedDigest !== 'string' || !digestPattern.test(expectedDigest)) throw unconfirmed();
  return { stageName, archiveName, expectedDigest };
}

function owned(info: BigIntStats): boolean {
  return info.uid === BigInt(process.getuid!()) && info.gid === BigInt(process.getgid!()) &&
    (info.mode & 0o077n) === 0n && info.ino !== 0n;
}

function sameIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid && a.mode === b.mode;
}

function sameFileData(a: BigIntStats, b: BigIntStats): boolean {
  return sameIdentity(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs;
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return sameFileData(a, b) && a.ctimeNs === b.ctimeNs && a.nlink === b.nlink;
}

function privateFile(info: BigIntStats): boolean {
  return info.isFile() && owned(info) && (info.mode & 0o777n) === 0o600n &&
    info.size > 0n && info.size <= BigInt(Number.MAX_SAFE_INTEGER);
}

async function metadata(path: string): Promise<BigIntStats | null> {
  try { return await lstat(path, { bigint: true }); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function anchorDirectory(path: string, canonical: string, handles: FileHandle[]): Promise<DirectoryAnchor> {
  const before = await lstat(path, { bigint: true });
  if (!before.isDirectory() || !owned(before) || (before.mode & 0o700n) !== 0o700n ||
      await realpath(path) !== canonical) throw unconfirmed();
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  handles.push(handle);
  const info = await handle.stat({ bigint: true });
  if (!sameIdentity(before, info) || await realpath(fdPath(handle)) !== canonical) throw unconfirmed();
  return { canonical, handle, info };
}

async function verifyDirectory(anchor: DirectoryAnchor): Promise<void> {
  const [path, descriptor] = await Promise.all([metadata(anchor.canonical), anchor.handle.stat({ bigint: true })]);
  if (!path || !sameIdentity(anchor.info, path) || !sameIdentity(anchor.info, descriptor) ||
      await realpath(anchor.canonical) !== anchor.canonical || await realpath(fdPath(anchor.handle)) !== anchor.canonical) throw unconfirmed();
}

async function anchorFile(path: string, handles: FileHandle[], expectedLinks = 1n): Promise<FileAnchor> {
  const before = await lstat(path, { bigint: true });
  if (!privateFile(before) || before.nlink !== expectedLinks) throw unconfirmed();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  handles.push(handle);
  const info = await handle.stat({ bigint: true });
  if (!sameFile(before, info)) throw unconfirmed();
  return { path, handle, info };
}

async function verifyFile(anchor: FileAnchor, expected: BigIntStats, published?: string): Promise<void> {
  const [descriptor, path] = await Promise.all([anchor.handle.stat({ bigint: true }), metadata(anchor.path)]);
  if (!path || !sameFile(expected, descriptor) || !sameFile(expected, path)) throw unconfirmed();
  if (published !== undefined) {
    const target = await metadata(published);
    if (!target || !target.isFile() || !sameFile(expected, target)) throw unconfirmed();
  }
}

async function linkedFile(anchor: FileAnchor, published: string): Promise<BigIntStats> {
  const info = await anchor.handle.stat({ bigint: true });
  if (!privateFile(info) || !sameFileData(anchor.info, info) || info.nlink !== 2n) throw unconfirmed();
  await verifyFile(anchor, info, published);
  return info;
}

async function verifyContents(archive: FileAnchor, sidecar: FileAnchor, candidate: PublicationCandidate): Promise<void> {
  if (sidecar.info.size > 4096n) throw unconfirmed();
  const expectedSidecar = Buffer.from(checksumSidecarContents(candidate.archiveName, candidate.expectedDigest));
  const read = Buffer.alloc(Number(sidecar.info.size));
  const { bytesRead } = await sidecar.handle.read(read, 0, read.length, 0);
  if (bytesRead !== read.length || !read.equals(expectedSidecar)) throw unconfirmed();
  const hash = createHash('sha256');
  let size = 0n;
  for await (const chunk of archive.handle.createReadStream({ start: 0, end: Number(archive.info.size) - 1, autoClose: false })) {
    hash.update(chunk);
    size += BigInt(chunk.length);
  }
  if (size !== archive.info.size || hash.digest('hex') !== candidate.expectedDigest) throw unconfirmed();
}

interface PublicationFiles {
  readonly ancestors: readonly DirectoryAnchor[];
  readonly directory: DirectoryAnchor;
  readonly stage: DirectoryAnchor;
  readonly archive: FileAnchor;
  readonly sidecar: FileAnchor;
  readonly target: string;
  readonly targetSidecar: string;
}

async function assertPublicationScope(root: string, lease: unknown, files: PublicationFiles): Promise<void> {
  await assertActualRuntimeLockHeld(root, lease);
  for (const ancestor of files.ancestors) await verifyDirectory(ancestor);
  await verifyDirectory(files.directory);
  await verifyDirectory(files.stage);
}

async function removeOnlyConfirmedOwnSidecar(root: string, lease: unknown, files: PublicationFiles): Promise<void> {
  try {
    await assertPublicationScope(root, lease, files);
    const archive = await metadata(files.target);
    // If the archive link may have succeeded, preserve both. Never presume
    // absence after an uncertain error or touch an archive at the destination.
    if (archive && archive.ino === files.archive.info.ino && archive.dev === files.archive.info.dev) return;
    await linkedFile(files.sidecar, files.targetSidecar);
    await unlink(files.targetSidecar);
    await files.directory.handle.sync();
  } catch {
    // Cleanup is optional only for a positively identified own partial link.
    // Unknown identity or failure is preserved for explicit recovery.
  }
}

async function publishPair(root: string, lease: unknown, files: PublicationFiles, candidate: PublicationCandidate) {
  await verifyContents(files.archive, files.sidecar, candidate);
  await files.archive.handle.sync();
  await files.sidecar.handle.sync();
  await assertPublicationScope(root, lease, files);
  await verifyFile(files.archive, files.archive.info);
  await verifyFile(files.sidecar, files.sidecar.info);
  if (await metadata(files.target)) throw unconfirmed();
  await link(files.sidecar.path, files.targetSidecar);
  const sidecarLinked = await linkedFile(files.sidecar, files.targetSidecar);
  await assertPublicationScope(root, lease, files);
  await verifyFile(files.archive, files.archive.info);
  try { await link(files.archive.path, files.target); }
  catch (error) {
    await removeOnlyConfirmedOwnSidecar(root, lease, files);
    throw error;
  }
  // From here no cleanup can safely presume that publication did not happen.
  const archiveLinked = await linkedFile(files.archive, files.target);
  await verifyContents(files.archive, files.sidecar, candidate);
  await files.archive.handle.sync();
  await files.sidecar.handle.sync();
  await verifyFile(files.archive, archiveLinked, files.target);
  await verifyFile(files.sidecar, sidecarLinked, files.targetSidecar);
  await assertPublicationScope(root, lease, files);
  await files.directory.handle.sync();
  await assertPublicationScope(root, lease, files);
  await verifyFile(files.archive, archiveLinked, files.target);
  await verifyFile(files.sidecar, sidecarLinked, files.targetSidecar);
  return { archive: archiveLinked, sidecar: sidecarLinked };
}

async function openPublicationFiles(root: string, candidate: PublicationCandidate, handles: FileHandle[], links: bigint): Promise<PublicationFiles> {
  if (await realpath(root) !== root) throw unconfirmed();
  const localPath = join(root, '.local');
  const local = await anchorDirectory(localPath, localPath, handles);
  const hardenedPath = join(localPath, 'hardened');
  const hardened = await anchorDirectory(join(fdPath(local.handle), 'hardened'), hardenedPath, handles);
  const backupPath = join(hardenedPath, 'backups');
  const directory = await anchorDirectory(join(fdPath(hardened.handle), 'backups'), backupPath, handles);
  const stage = await anchorDirectory(join(fdPath(directory.handle), candidate.stageName), join(backupPath, candidate.stageName), handles);
  const staged = join(fdPath(stage.handle), candidate.archiveName);
  const target = join(fdPath(directory.handle), candidate.archiveName);
  const archive = await anchorFile(staged, handles, links);
  const sidecar = await anchorFile(staged + '.sha256', handles, links);
  return { ancestors: [local, hardened], directory, stage, archive, sidecar, target, targetSidecar: target + '.sha256' };
}

function directoryIdentities(files: PublicationFiles): readonly BigIntStats[] {
  return [...files.ancestors, files.directory, files.stage].map(anchor => anchor.info);
}

async function closePublicationHandles(handles: FileHandle[]): Promise<void> {
  const closed = await Promise.allSettled(handles.reverse().map(handle => handle.close()));
  if (closed.some(result => result.status === 'rejected')) throw unconfirmed();
}

/**
 * Internal one-shot publication seam for a stage already authenticated by the
 * canonical backup engine. No runtime operations, CLI flags or journal recovery
 * are exposed here. Full cross-process recovery still requires a durable journal.
 */
export async function publishDurableBackupPair(root: string, lease: unknown, input: unknown): Promise<DurableBackupPair> {
  if (process.platform !== 'linux' || typeof process.getuid !== 'function' || typeof process.getgid !== 'function') throw unconfirmed();
  await assertActualRuntimeLockHeld(root, lease);
  const candidate = parseCandidate(input);
  if (!lease || typeof lease !== 'object' || attemptedLeases.has(lease)) throw unconfirmed();
  attemptedLeases.add(lease);
  const handles: FileHandle[] = [];
  let pair: DurableBackupPair;
  let proof: PairEvidence;
  try {
    const files = await openPublicationFiles(root, candidate, handles, 1n);
    const linked = await publishPair(root, lease, files, candidate);
    pair = Object.freeze({ kind: 'durable-pair', archiveName: candidate.archiveName, digest: candidate.expectedDigest, sizeBytes: Number(files.archive.info.size) });
    proof = { root, lease, candidate, directories: directoryIdentities(files), ...linked };
  } catch {
    throw unconfirmed();
  } finally { await closePublicationHandles(handles); }
  durableEvidence.set(pair, proof);
  return pair;
}

/** Same live lease and retained identities only; a structural copy is not evidence. */
export async function assertDurableBackupPair(root: string, lease: unknown, pair: unknown): Promise<DurableBackupPair> {
  await assertActualRuntimeLockHeld(root, lease);
  const proof = pair && typeof pair === 'object' ? durableEvidence.get(pair) : undefined;
  if (!proof || proof.root !== root || proof.lease !== lease) throw unconfirmed();
  const handles: FileHandle[] = [];
  try {
    const files = await openPublicationFiles(root, proof.candidate, handles, 2n);
    const directories = directoryIdentities(files);
    if (directories.length !== proof.directories.length ||
        directories.some((info, index) => !sameIdentity(info, proof.directories[index]!))) throw unconfirmed();
    await assertPublicationScope(root, lease, files);
    await verifyFile(files.archive, proof.archive, files.target);
    await verifyFile(files.sidecar, proof.sidecar, files.targetSidecar);
    await verifyContents(files.archive, files.sidecar, proof.candidate);
    await verifyFile(files.archive, proof.archive, files.target);
    await verifyFile(files.sidecar, proof.sidecar, files.targetSidecar);
    await assertPublicationScope(root, lease, files);
    return pair as DurableBackupPair;
  } catch {
    throw unconfirmed();
  } finally { await closePublicationHandles(handles); }
}

/** Retire only the two exact staged links after a positively verified pair.
 * Any failure is conservative; published archive/checksum are never removed.
 */
export async function retireDurableBackupStage(root: string, lease: unknown, pair: unknown): Promise<void> {
  const verified = await assertDurableBackupPair(root, lease, pair);
  const proof = durableEvidence.get(verified);
  if (!proof) throw unconfirmed();
  durableEvidence.delete(verified); // no second cleanup attempt
  const handles: FileHandle[] = [];
  try {
    const files = await openPublicationFiles(root, proof.candidate, handles, 2n);
    if (directoryIdentities(files).some((info, index) => !sameIdentity(info, proof.directories[index]!))) throw unconfirmed();
    const names = [proof.candidate.archiveName, proof.candidate.archiveName + '.sha256'].sort();
    if ((await readdir(fdPath(files.stage.handle))).sort().join('|') !== names.join('|')) throw unconfirmed();
    await verifyFile(files.archive, proof.archive, files.target);
    await verifyFile(files.sidecar, proof.sidecar, files.targetSidecar);
    await assertPublicationScope(root, lease, files);
    await unlink(files.archive.path);
    await verifyRetiredLink(files.archive, proof.archive, files.target);
    await assertPublicationScope(root, lease, files);
    await verifyFile(files.sidecar, proof.sidecar, files.targetSidecar);
    await unlink(files.sidecar.path);
    await verifyRetiredLink(files.sidecar, proof.sidecar, files.targetSidecar);
    await assertPublicationScope(root, lease, files);
    if ((await readdir(fdPath(files.stage.handle))).length !== 0) throw unconfirmed();
    await files.stage.handle.sync();
    await rmdir(join(fdPath(files.directory.handle), proof.candidate.stageName));
    await files.directory.handle.sync();
    await assertActualRuntimeLockHeld(root, lease);
    for (const directory of [...files.ancestors, files.directory]) await verifyDirectory(directory);
    if (await metadata(join(fdPath(files.directory.handle), proof.candidate.stageName))) throw unconfirmed();
    await verifyRetiredLink(files.archive, proof.archive, files.target);
    await verifyRetiredLink(files.sidecar, proof.sidecar, files.targetSidecar);
  } catch {
    throw unconfirmed();
  } finally { await closePublicationHandles(handles); }
}

async function verifyRetiredLink(anchor: FileAnchor, previous: BigIntStats, target: string): Promise<void> {
  const info = await anchor.handle.stat({ bigint: true });
  const published = await metadata(target);
  if (!privateFile(info) || !sameFileData(previous, info) || info.nlink !== 1n ||
      !published || !sameFile(info, published)) throw unconfirmed();
  await anchor.handle.sync();
  const after = await metadata(target);
  if (!after || !sameFile(info, after) || !sameFile(info, await anchor.handle.stat({ bigint: true }))) throw unconfirmed();
}
