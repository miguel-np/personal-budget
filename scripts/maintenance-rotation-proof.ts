import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { checksumSidecarContents } from './backup-restore.js';
import { initialJournalRecord, type JournalRecord } from './maintenance-journal-record.js';
import { createMaintenanceJournalAfterSyntheticRotation, isJournalWriterLease, type MaintenanceJournalHandle } from './maintenance-journal.js';
import {
  archiveCompletedForProof, eligibleHistory, inspectMaintenanceHistory, readCompletedSnapshotForProof,
  retireCompletedForProof, verifyCompletedSnapshot, type CompletedSnapshot, type HistoryEntry,
} from './maintenance-journal-history.js';
import {
  assertSyntheticRotationRoot, closeRotationHandles, fdPath, openMaintenanceParents, openPrivateFile,
  privateDirectory, readPrivateBytes, rotationUnavailable, sameFile, sameIdentity, verifyPrivateFile, verifyRotationScope,
} from './maintenance-rotation-files.js';

interface ArchiveExpected {
  readonly operationId: string;
  readonly archiveName: string;
  readonly digest: string;
  readonly manifestHash: string;
  readonly imageId: string;
  readonly platform: string;
}
interface OwnerExpected {
  readonly bootId: string;
  readonly contextHash: string;
  readonly imageId: string;
  readonly platform: string;
}
interface NewIntent extends OwnerExpected { readonly operationId: string }

/**
 * Explicit test-only providers. No actual AES/manifest or owner/runtime
 * authentication is implemented here; these callbacks may be injected only
 * in a disposable, marked synthetic root. Never wire them to a user action.
 */
export interface SyntheticRotationProviders {
  verifyCanonicalArchive(expected: ArchiveExpected): Promise<(ArchiveExpected & { kind: 'synthetic-canonical-authenticated' }) | null>;
  verifyCurrentOwner(expected: OwnerExpected): Promise<(OwnerExpected & { kind: 'synthetic-current-ready' }) | null>;
}

interface Readback {
  readonly directories: readonly BigIntStats[];
  readonly archive: BigIntStats;
  readonly sidecar: BigIntStats;
  readonly key: BigIntStats;
}
interface Authorization {
  readonly root: string;
  readonly lease: unknown;
  readonly snapshot: CompletedSnapshot;
  readonly entries: readonly HistoryEntry[];
  readonly intent: NewIntent;
  readonly archiveExpected: ArchiveExpected;
  readonly ownerExpected: OwnerExpected;
  readonly readback: Readback;
  readonly providers: SyntheticRotationProviders;
}
declare const authorizationBrand: unique symbol;
export interface SyntheticRotationAuthorization { readonly [authorizationBrand]: true }
const authorizations = new WeakMap<object, Authorization>();
const attempted = new WeakSet<object>();

function expectedArchive(record: JournalRecord): ArchiveExpected {
  if (record.phase !== 'complete' || record.runtimeStatus !== 'ready-under-lock' || record.archiveStatus !== 'verified' ||
      !record.archive?.digest || !record.archive.manifestHash) throw rotationUnavailable();
  return Object.freeze({
    operationId: record.operationId, archiveName: record.archive.name, digest: record.archive.digest,
    manifestHash: record.archive.manifestHash, imageId: record.imageId, platform: record.platform,
  });
}

function parseIntent(value: unknown): NewIntent {
  const record = initialJournalRecord(value);
  return Object.freeze({
    operationId: record.operationId, bootId: record.bootId, contextHash: record.contextHash,
    imageId: record.imageId, platform: record.platform,
  });
}

function exactEvidence(value: unknown, expected: object): boolean {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== Object.keys(expected).length) return false;
  const fields = Object.getOwnPropertyDescriptors(value);
  return Object.entries(expected).every(([key, field]) =>
    fields[key] !== undefined && Object.hasOwn(fields[key], 'value') && fields[key].value === field);
}

/** Actual read-only ciphertext/sidecar and structural original-key proof. */
async function readArchiveBytes(root: string, lease: unknown, expected: ArchiveExpected): Promise<Readback> {
  const handles: FileHandle[] = [];
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const backups = await privateDirectory(join(fdPath(parents.hardened.handle), 'backups'), join(parents.hardened.canonical, 'backups'), handles);
    const path = join(fdPath(backups.handle), expected.archiveName);
    const archive = await openPrivateFile(path, BigInt(Number.MAX_SAFE_INTEGER), handles);
    const sidecar = await openPrivateFile(path + '.sha256', 4096n, handles);
    const key = await openPrivateFile(join(fdPath(parents.hardened.handle), 'backup-key.bin'), 32n, handles);
    // Structural evidence only. Never read or replace the original key here.
    if (key.info.size !== 32n || !(await readPrivateBytes(sidecar)).equals(Buffer.from(checksumSidecarContents(expected.archiveName, expected.digest)))) throw rotationUnavailable();
    const hash = createHash('sha256');
    let size = 0n;
    for await (const chunk of archive.handle.createReadStream({ start: 0, end: Number(archive.info.size) - 1, autoClose: false })) {
      hash.update(chunk); size += BigInt(chunk.length);
    }
    if (size !== archive.info.size || hash.digest('hex') !== expected.digest) throw rotationUnavailable();
    for (const file of [archive, sidecar, key]) await verifyPrivateFile(file);
    await verifyRotationScope(root, lease, parents, [backups]);
    return { directories: [parents.local.info, parents.hardened.info, backups.info], archive: archive.info, sidecar: sidecar.info, key: key.info };
  } finally { await closeRotationHandles(handles); }
}

function sameReadback(a: Readback, b: Readback): boolean {
  return a.directories.every((info, index) => sameIdentity(info, b.directories[index]!)) &&
    sameFile(a.archive, b.archive) && sameFile(a.sidecar, b.sidecar) && sameFile(a.key, b.key);
}

async function verifyInjectedProofs(providers: SyntheticRotationProviders, archive: ArchiveExpected, owner: OwnerExpected): Promise<void> {
  const canonical = await providers.verifyCanonicalArchive(archive);
  if (!exactEvidence(canonical, { kind: 'synthetic-canonical-authenticated', ...archive })) throw rotationUnavailable();
  const current = await providers.verifyCurrentOwner(owner);
  if (!exactEvidence(current, { kind: 'synthetic-current-ready', ...owner })) throw rotationUnavailable();
}

async function revalidate(binding: Authorization): Promise<void> {
  await assertSyntheticRotationRoot(binding.root, binding.lease);
  const readback = await readArchiveBytes(binding.root, binding.lease, binding.archiveExpected);
  if (!sameReadback(binding.readback, readback)) throw rotationUnavailable();
  await verifyInjectedProofs(binding.providers, binding.archiveExpected, binding.ownerExpected);
  const after = await readArchiveBytes(binding.root, binding.lease, binding.archiveExpected);
  if (!sameReadback(binding.readback, after)) throw rotationUnavailable();
}

/** Prepare an opaque, one-use synthetic proof under a fresh exact live lease. */
export async function authorizeSyntheticRotation(
  root: string, lease: unknown, input: unknown, providers: SyntheticRotationProviders,
): Promise<SyntheticRotationAuthorization> {
  try {
    await assertSyntheticRotationRoot(root, lease);
    if (!lease || typeof lease !== 'object' || isJournalWriterLease(lease) || attempted.has(lease)) throw rotationUnavailable();
    attempted.add(lease);
    const intent = parseIntent(input);
    const snapshot = await readCompletedSnapshotForProof(root, lease);
    const record = snapshot.record;
    if (intent.contextHash !== record.contextHash || intent.imageId !== record.imageId ||
        intent.platform !== record.platform || intent.bootId === record.bootId) throw rotationUnavailable();
    const entries = eligibleHistory(await inspectMaintenanceHistory(root, lease), record.operationId, intent.operationId);
    const archiveExpected = expectedArchive(record);
    const ownerExpected = Object.freeze({ bootId: intent.bootId, contextHash: intent.contextHash, imageId: intent.imageId, platform: intent.platform });
    const readback = await readArchiveBytes(root, lease, archiveExpected);
    await verifyInjectedProofs(providers, archiveExpected, ownerExpected);
    if (!sameReadback(readback, await readArchiveBytes(root, lease, archiveExpected))) throw rotationUnavailable();
    await verifyCompletedSnapshot(root, lease, snapshot);
    const token = Object.freeze(Object.create(null)) as SyntheticRotationAuthorization;
    authorizations.set(token, { root, lease, snapshot, entries, intent, archiveExpected, ownerExpected, readback, providers });
    return token;
  } catch { throw rotationUnavailable(); }
}

/** Synthetic archival and fresh intent only, never restart, create backup or restore. */
export async function executeSyntheticRotation(root: string, lease: unknown, token: unknown): Promise<MaintenanceJournalHandle> {
  const binding = token && typeof token === 'object' ? authorizations.get(token) : undefined;
  if (!binding || binding.root !== root || binding.lease !== lease) throw rotationUnavailable();
  authorizations.delete(token as object);
  try {
    await revalidate(binding);
    await verifyCompletedSnapshot(root, lease, binding.snapshot);
    const archived = await archiveCompletedForProof(root, lease, binding.snapshot, binding.entries);
    await revalidate(binding);
    const retirement = await retireCompletedForProof(root, lease, archived);
    await revalidate(binding);
    return await createMaintenanceJournalAfterSyntheticRotation(root, lease, retirement, binding.intent);
  } catch { throw rotationUnavailable(); }
}
