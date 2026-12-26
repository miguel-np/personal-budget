import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, readdir, readFile, rm, statfs } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { createGunzip } from 'node:zlib';
import { validateArchiveEntryTypes, validateArchiveMembers, validateBackupManifest, type BackupManifest } from './backup-restore.js';
import { validateBudgetStateSnapshot } from './actual-backup-state-bundle.js';
import { decryptBackupFile } from './backup-encryption.js';

const exec = promisify(execFile);
const archiveRoot = 'personal-budget-backup';
const actualRoot = 'actual-server-data';
const appStateRoot = 'personal-budget-state';
const maxReviewExpandedBytes = 128 * 1024 * 1024;
const maxReviewMembers = 10_000;

export interface ExtractedBackupBundle {
  readonly stage: string;
  readonly bundle: string;
  readonly manifest: BackupManifest;
}

async function checksumFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
async function assertDirectory(path: string, message: string): Promise<void> {
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error(message);
}

type ReviewMode = false | true | 'completed-archive';

function tar(root: string, args: string[], boundedReview: ReviewMode) {
  return exec(boundedReview ? '/usr/bin/tar' : 'tar', args, {
    cwd: root, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024,
    ...(boundedReview ? { timeout: 30_000, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } } : {}),
  });
}

async function verifyExpandedSize(path: string, limit: bigint): Promise<void> {
  const input = createReadStream(path);
  const expanded = input.pipe(createGunzip());
  input.on('error', error => expanded.destroy(error));
  let size = 0n;
  try {
    for await (const chunk of expanded) {
      size += BigInt(chunk.length);
      if (size > limit) throw new Error('Backup review expansion exceeds its available bound.');
    }
  } finally { input.destroy(); expanded.destroy(); }
}

function verifyBoundedMembers(members: readonly string[], details: readonly string[], limit: bigint, completed: boolean): void {
  if (members.length > (completed ? 20_000 : maxReviewMembers) || members.length !== details.length) throw new Error('Backup review has too many archive entries.');
  const normalized = members.map(member => member.replace(/\/$/u, ''));
  if (new Set(normalized).size !== normalized.length || normalized.some(member =>
    member.length > 512 || /[\u0000-\u0020\u007f\\]/u.test(member) ||
    (completed && member.split('/').length > 24) || member.split('/').some(part => part === '' || part === '.'))) throw new Error('Backup review has ambiguous archive member names.');
  let size = 0n;
  for (const [index, entry] of details.entries()) {
    // GNU tar numeric ownership and full-time listing: reject unrecognized
    // formats rather than guessing a size; this also bounds sparse logical files.
    // Only extract owner-traversable/writable directories, so all private
    // plaintext can be retired; reject special permission bits as well.
    const match = /^(?:drwx[rwx-]{6}|-r[w-][x-][rwx-]{6})\s+\d+\/\d+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s(.+)$/u.exec(entry);
    if (!match || match[2] !== members[index]) throw new Error('Backup review cannot establish archive entry sizes.');
    size += BigInt(match[1]!);
    if (size > limit) throw new Error('Backup review logical size exceeds its available bound.');
  }
}

/** Canonical member/type checks used by both backup and restore. */
export async function archiveMembers(root: string, archive: string, boundedReview: ReviewMode = false): Promise<string[]> {
  const availableExpansion = async (): Promise<bigint> => {
    const space = await statfs(archive, { bigint: true });
    const usable = space.bavail * space.bsize - 16n * 1024n * 1024n;
    if (usable <= 0n) throw new Error('Insufficient private backup review space.');
    return usable;
  };
  if (boundedReview) await verifyExpandedSize(archive, boundedReview === true ? BigInt(maxReviewExpandedBytes) : await availableExpansion());
  const [listing, detailedListing] = await Promise.all([
    tar(root, ['-tzf', archive], boundedReview),
    tar(root, [...(boundedReview ? ['--numeric-owner','--full-time'] : []), '-tvzf', archive], boundedReview),
  ]);
  const lines = listing.stdout.split(/\r?\n/);
  const members = (boundedReview ? lines : lines.map(item => item.trim())).filter(Boolean);
  const entries = detailedListing.stdout.split(/\r?\n/).filter(Boolean);
  validateArchiveMembers(members, archiveRoot);
  validateArchiveEntryTypes(entries);
  if (new Set(members).size !== members.length) throw new Error('Backup archive contains duplicate paths.');
  if (boundedReview) {
    const completed = boundedReview === 'completed-archive';
    // Space is checked again after scanning. Account for per-entry allocation
    // overhead as well as sparse logical size, without a fixture-sized cap.
    const limit = completed ? await availableExpansion() - 65_536n * BigInt(members.length) : BigInt(maxReviewExpandedBytes);
    if (limit <= 0n) throw new Error('Insufficient private backup review space.');
    verifyBoundedMembers(members, entries, limit, completed);
  }
  return members;
}

async function validateExtractedBundle(bundle: string): Promise<BackupManifest> {
  await assertDirectory(bundle, 'Backup bundle root is missing.');
  await assertDirectory(join(bundle, actualRoot), 'Backup is missing Actual server data.');
  await assertDirectory(join(bundle, appStateRoot), 'Backup is missing Personal Budget state directory.');
  const manifestPath = join(bundle, 'backup-manifest.json');
  const rootEntries = (await readdir(bundle)).sort();
  if (rootEntries.join('|') !== ['actual-server-data', 'backup-manifest.json', 'personal-budget-state'].sort().join('|')) {
    throw new Error('Backup bundle contains unexpected top-level entries.');
  }
  const manifestInfo = await lstat(manifestPath).catch(() => null);
  if (!manifestInfo?.isFile() || manifestInfo.isSymbolicLink()) throw new Error('Backup manifest is missing or unsafe.');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown;
  validateBackupManifest(manifest);
  await validateBudgetStateSnapshot(join(bundle, appStateRoot), manifest, { assertDirectory, checksumFile });
  return manifest;
}

/** Shared canonical decryption and validation. Caller owns the private staging parent. */
export async function extractAndValidateBackup(root: string, archive: string, key: Buffer, parent: string, boundedReview: ReviewMode = false): Promise<ExtractedBackupBundle> {
  const info = await lstat(archive).catch(() => null);
  const sidecarInfo = await lstat(archive + '.sha256').catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink() || !sidecarInfo?.isFile() || sidecarInfo.isSymbolicLink() || sidecarInfo.size > 4_096) {
    throw new Error('Encrypted backup archive or checksum is missing or unsafe.');
  }
  const sidecar = await readFile(archive + '.sha256', 'utf8');
  const [expected, namedFile] = sidecar.trim().split(/\s+/);
  if (!expected || namedFile !== basename(archive) || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error('Backup checksum file is invalid.');
  }
  if (await checksumFile(archive) !== expected) throw new Error('Backup checksum verification failed.');

  const stage = await mkdtemp(join(parent, '.personal-budget-restore-stage-'));
  const plaintext = join(stage, 'verified.tar.gz');
  try {
    await decryptBackupFile(archive, plaintext, key);
    await archiveMembers(root, plaintext, boundedReview);
    await tar(root, [...(boundedReview ? ['--no-same-owner','--same-permissions'] : []), '-xzf', plaintext, '-C', stage], boundedReview);
    const bundle = join(stage, archiveRoot);
    const manifest = await validateExtractedBundle(bundle);
    return { stage, bundle, manifest };
  } catch (error) {
    // For the synthetic bounded path the outer positively owned scratch
    // directory owns every generated entry and performs checked cleanup.
    if (!boundedReview) await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
