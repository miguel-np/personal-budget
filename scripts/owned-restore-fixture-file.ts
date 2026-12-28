import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';

const unavailable = () => Error('Synthetic restore fixture configuration is unconfirmed; preserve existing files.');
const maxBytes = 65_536;
type State = 'held' | 'installing' | 'installed' | 'restoring' | 'restored' | 'failed' | 'closed';

function privateFile(info: BigIntStats): boolean {
  return info.isFile() && info.mode === 0o100600n && info.nlink === 1n &&
    info.uid === BigInt(process.getuid!()) && info.gid === BigInt(process.getgid!());
}
function sameIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid && a.mode === b.mode && a.nlink === b.nlink;
}
function sameObservation(a: BigIntStats, b: BigIntStats): boolean {
  return sameIdentity(a,b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

async function observe(path: string, file: FileHandle, identity: BigIntStats): Promise<BigIntStats> {
  const named = await lstat(path, { bigint: true }), held = await file.stat({ bigint: true });
  if (!privateFile(named) || !privateFile(held) || !sameIdentity(identity, held) ||
      !sameObservation(named, held) || await realpath(path) !== path) throw unavailable();
  return held;
}
async function verifyBytes(path: string, file: FileHandle, identity: BigIntStats, expected: Buffer): Promise<void> {
  const before = await observe(path, file, identity);
  if (before.size !== BigInt(expected.length)) throw unavailable();
  const actual = Buffer.alloc(expected.length);
  try {
    const { bytesRead } = await file.read(actual, 0, actual.length, 0);
    if (bytesRead !== actual.length || !actual.equals(expected) ||
        !sameObservation(before, await observe(path, file, identity))) throw unavailable();
  } finally { actual.fill(0); }
}

export interface HeldRestoreFixtureEnvironment {
  install(): Promise<void>;
  verifyInstalled(): Promise<void>;
  restoreWhenOwnerAbsent(ownerAbsent: () => Promise<boolean>): Promise<boolean>;
  close(): Promise<void>;
}

/** Held canonical synthetic fixture .env only. The caller must positively
 * establish the published disposable fixture and owner absence before install.
 * A retained FD protects against replacing a named inode, not same-UID CAS. */
export async function holdRestoreFixtureEnvironment(root: string, original: string, configured: string): Promise<HeldRestoreFixtureEnvironment> {
  if (process.platform !== 'linux' || typeof process.getuid !== 'function' || typeof process.getgid !== 'function' ||
      Buffer.byteLength(original) > maxBytes || Buffer.byteLength(configured) > maxBytes) throw unavailable();
  const originalBytes = Buffer.from(original), configuredBytes = Buffer.from(configured);
  let file: FileHandle | undefined;
  try {
    if (await realpath(root) !== root) throw unavailable();
    const path = join(root, '.env');
    const named = await lstat(path, { bigint: true });
    if (!privateFile(named)) throw unavailable();
    file = await open(path, constants.O_RDWR | constants.O_NOFOLLOW);
    const held = file, identity = await held.stat({ bigint: true });
    if (!sameObservation(named, identity)) throw unavailable();
    await verifyBytes(path, held, identity, originalBytes);
    return fixtureFile(path, held, identity, originalBytes, configuredBytes);
  } catch {
    originalBytes.fill(0);configuredBytes.fill(0);
    await file?.close().catch(() => undefined);
    throw unavailable();
  }
}

function fixtureFile(path: string, file: FileHandle, identity: BigIntStats, original: Buffer, configured: Buffer): HeldRestoreFixtureEnvironment {
  let state: State = 'held';
  const verify = (bytes: Buffer) => verifyBytes(path, file, identity, bytes);
  async function replace(expected: Buffer, target: Buffer) {
    await verify(expected);
    const { bytesWritten } = await file.write(target, 0, target.length, 0);
    if (bytesWritten !== target.length) throw unavailable();
    await file.truncate(target.length);await file.sync();
    await verify(target);
  }
  async function install() {
    if (state !== 'held') throw unavailable();
    state = 'installing';
    try { await replace(original, configured);state = 'installed'; }
    catch { state = 'failed';throw unavailable(); }
  }
  async function verifyInstalled() {
    if (state !== 'installed') throw unavailable();
    try { await verify(configured); } catch { state = 'failed';throw unavailable(); }
  }
  async function restoreWhenOwnerAbsent(ownerAbsent: () => Promise<boolean>) {
    if (state !== 'installed') return false;
    try {
      if (!await ownerAbsent()) return false;
      await verify(configured);
      if (!await ownerAbsent()) return false;
      state = 'restoring';await replace(configured, original);state = 'restored';return true;
    } catch { state = 'failed';throw unavailable(); }
  }
  async function close() {
    if (state === 'closed') return;
    state = 'closed';original.fill(0);configured.fill(0);await file.close();
  }
  return Object.freeze({ install, verifyInstalled, restoreWhenOwnerAbsent, close });
}

/** A successful native acceptance must include positive configuration cleanup.
 * Failed/uncertain operations may retain their fixture instead of rewriting it. */
export async function finishRestoreFixtureEnvironment(configuration: HeldRestoreFixtureEnvironment | undefined, ownerAbsent: () => Promise<boolean>, successful: boolean): Promise<void> {
  try {
    const restored = await configuration?.restoreWhenOwnerAbsent(ownerAbsent);
    if (successful && restored !== true) throw unavailable();
  } finally { await configuration?.close(); }
}
