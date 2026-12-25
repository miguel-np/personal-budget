import { lstat, open, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';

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

export async function withActualRuntimeLock(root, operation) {
  const local = join(root, '.local');
  const hardened = join(local, 'hardened');
  await assertLockDirectory(local);
  await assertLockDirectory(hardened);
  const path = join(hardened, '.runtime-operation.lock');
  const handle = await acquireLock(path);
  let identity;
  let operationError;
  try {
    identity = await handle.stat({ bigint: true });
    if (identity.ino === 0n) throw new Error('Cannot identify the exclusive runtime lock inode.');
    await handle.chmod(0o600);
    await handle.writeFile(JSON.stringify({ version: 1, pid: process.pid, createdAt: new Date().toISOString() }) + '\n');
    await handle.sync();
    return await operation();
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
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
