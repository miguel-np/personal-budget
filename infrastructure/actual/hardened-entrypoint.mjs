import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const markerName = '.personal-budget-hardened-runtime';
export const markerContent = 'personal-budget-actual:26.12.0-hardened\n';

function requireOwner(uid, gid) {
  if (!Number.isInteger(uid) || !Number.isInteger(gid) || uid <= 0 || gid <= 0) {
    throw new Error('Actual hardened must run as an unprivileged user and group.');
  }
}

function requirePrivateDirectory(info, uid, gid) {
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== uid || info.gid !== gid ||
      (info.mode & 0o077) !== 0) {
    throw new Error('Actual data directory must be a private directory owned by the runtime user. No data was changed.');
  }
}

function requirePrivateMarker(info, uid, gid) {
  if (!info.isFile() || info.uid !== uid || info.gid !== gid || info.nlink !== 1 ||
      (info.mode & 0o077) !== 0 || info.size !== Buffer.byteLength(markerContent)) {
    throw new Error('Actual hardened data marker is invalid. No automatic migration or repair is performed.');
  }
}

async function verifyExistingMarker(handle, uid, gid) {
  try {
    requirePrivateMarker(await handle.stat(), uid, gid);
    if (await handle.readFile('utf8') !== markerContent) {
      throw new Error('Actual data belongs to an unapproved runtime. Preserve the data and backup before proceeding.');
    }
  } finally {
    await handle.close();
  }
}

async function initializeFreshDirectory(dataDir, marker, uid, gid) {
  if ((await readdir(dataDir)).length !== 0) {
    throw new Error('Actual data exists without a hardened runtime marker. Automatic migration is blocked; preserve the data and backups.');
  }
  const handle = await open(marker, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    const entries = await readdir(dataDir);
    if (entries.length !== 1 || entries[0] !== markerName) {
      throw new Error('Actual data changed during first initialization. Preserve the directory and inspect it before proceeding.');
    }
    await handle.writeFile(markerContent, 'utf8');
    await handle.sync();
    requirePrivateMarker(await handle.stat(), uid, gid);
  } finally {
    await handle.close();
  }
  const directory = await open(dataDir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export async function ensureHardenedDataMarker(dataDir, uid, gid) {
  requireOwner(uid, gid);
  requirePrivateDirectory(await lstat(dataDir), uid, gid);
  const marker = join(dataDir, markerName);
  let existing;
  try {
    existing = await open(marker, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new Error('Actual hardened data marker cannot be opened safely. No data was changed.', { cause: error });
    }
    await initializeFreshDirectory(dataDir, marker, uid, gid);
    return;
  }
  await verifyExistingMarker(existing, uid, gid);
}

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== 'app.js' || typeof process.execve !== 'function') {
    throw new Error('Actual hardened requires the fixed server command on the supported Linux runtime.');
  }
  await ensureHardenedDataMarker('/data', process.getuid(), process.getgid());
  process.execve(process.execPath, [process.execPath, '/app/app.js']);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
