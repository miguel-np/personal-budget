import { lstat, open, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const liveLeases = new WeakMap();

async function assertLockDirectory(directory) {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || typeof process.getuid !== 'function' ||
      info.uid !== process.getuid() || (info.mode & 0o022) !== 0 || await realpath(directory) !== directory) {
    throw new Error('Unsafe runtime lock directory. Preserve the existing hardened directories and inspect their ownership and permissions.');
  }
}

async function acquireLock(path) {
  try {
    return await open(path, 'wx', 0o600);
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new Error('The hardened runtime operation lock already exists. Another operation may be active or a prior operation left a stale marker. Do not remove it automatically.');
    }
    throw error;
  }
}

async function releaseOwnedLock(path, identity) {
  const actual = await lstat(path, { bigint: true }).catch(() => null);
  if (!identity || !actual?.isFile() || actual.isSymbolicLink() || identity.ino === 0n ||
      actual.ino !== identity.ino || actual.dev !== identity.dev) {
    throw new Error('Runtime lock identity changed; no lock was removed. Inspect the preserved files before another operation.');
  }
  await unlink(path);
}

async function runActualRuntimeLock(root, operation) {
  const local = join(root, '.local');
  const hardened = join(local, 'hardened');
  await assertLockDirectory(local);
  await assertLockDirectory(hardened);
  const path = join(hardened, '.runtime-operation.lock');
  const handle = await acquireLock(path);
  let identity;
  let operationError;
  let lease;
  try {
    identity = await handle.stat({ bigint: true });
    if (identity.ino === 0n) throw new Error('Cannot identify the exclusive runtime lock inode.');
    await handle.chmod(0o600);
    await handle.writeFile(JSON.stringify({ version: 1, pid: process.pid, createdAt: new Date().toISOString() }) + '\n');
    await handle.sync();
    lease = Object.freeze(Object.create(null));
    liveLeases.set(lease, { root, local, hardened, path, handle, identity });
    return await operation(lease);
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    if (lease) liveLeases.delete(lease);
    try {
      await handle.close();
      await releaseOwnedLock(path, identity);
    } catch (releaseError) {
      if (operationError !== undefined) {
        const reason = operationError instanceof Error ? operationError.message : 'Runtime operation failed.';
        throw new AggregateError([operationError, releaseError], reason + '; runtime lock could not be safely released.');
      }
      throw releaseError;
    }
  }
}

/** Preserve the original no-argument callback contract. */
export function withActualRuntimeLock(root, operation) {
  return runActualRuntimeLock(root, () => operation());
}

/** Trusted internal maintenance callers take exactly the same exclusive lock. */
export async function withActualRuntimeLockLease(root, operation) {
  if (typeof process.getuid !== 'function' || typeof process.getgid !== 'function' ||
      await realpath(root).catch(() => null) !== root) {
    throw new Error('A real canonical runtime root is required for a live lease.');
  }
  return runActualRuntimeLock(root, operation);
}

function samePrivateMarker(original, current) {
  return current?.isFile() && !current.isSymbolicLink() && original.ino !== 0n &&
    current.ino === original.ino && current.dev === original.dev &&
    current.uid === BigInt(process.getuid()) && current.gid === BigInt(process.getgid()) &&
    (current.mode & 0o777n) === 0o600n && current.nlink === 1n;
}

/** Internal same-process evidence, not an external permission or stale PID. */
export async function assertActualRuntimeLockHeld(root, lease) {
  const binding = lease && typeof lease === 'object' ? liveLeases.get(lease) : undefined;
  if (!binding || binding.root !== root) throw new Error('A live runtime lock lease for this root is required.');
  try {
    if (await realpath(root) !== root) throw new Error('Unconfirmed root.');
    await assertLockDirectory(binding.local);
    await assertLockDirectory(binding.hardened);
    const [descriptor, path] = await Promise.all([
      binding.handle.stat({ bigint: true }), lstat(binding.path, { bigint: true }),
    ]);
    if (liveLeases.get(lease) !== binding ||
        !samePrivateMarker(binding.identity, descriptor) || !samePrivateMarker(binding.identity, path)) {
      throw new Error('Unconfirmed marker.');
    }
  } catch {
    throw new Error('Runtime lock identity changed; preserve the lock and existing files.');
  }
}
