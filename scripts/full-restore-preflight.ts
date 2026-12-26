import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { mkdtemp, open, readFile, realpath, rm, statfs, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { verifyCompletedSnapshot, verifyRetiredHistory, type CompletedSnapshot } from './maintenance-journal-history.js';
import { extractAndValidateBackup } from './backup-bundle-validation.js';
import { checksumSidecarContents } from './backup-restore.js';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';
import { resolveApprovedRuntimeForHost, type ValidatedActualRuntime } from './actual-runtime-preflight.js';
import { assertHardenedDataDirectory, assertMatchingBackupRuntime } from './actual-runtime-provenance.js';
import {
  closeRotationHandles, fdPath, listBoundedNames, openMaintenanceParents, openPrivateFile, privateDirectory,
  readPrivateBytes, sameFile, sameIdentity, verifyDirectory, verifyPrivateFile, verifyRotationScope,
  type PrivateFile, type PrivateDirectory, type MaintenanceParents,
} from './maintenance-rotation-files.js';

// This preflight is intentionally limited to a disposable synthetic root. The
// product's exclusive owner/boot/context proof is not implemented here.
const marker = '.full-restore-preflight-fixture';
const contextName = '.full-restore-preflight-context.json';
const maxCipherBytes = 64n * 1024n * 1024n;
const expiryMs = 120_000;
const contextSchema = z.object({ bootId: z.string().uuid(), contextHash: z.string().regex(/^[a-f0-9]{64}$/u) }).strict();
const unavailable = () => new Error('Full restore review unavailable. Preserve the archive, checksum and original key; no restore was attempted.');
class RetainedReviewScratchError extends Error {
  constructor() {
    super('Private review scratch was not retired. Preserve existing files; further reviews are blocked pending reconciliation. No restore was attempted.');
  }
}
function reviewError(error: unknown): Error {
  return error instanceof RetainedReviewScratchError ? error : unavailable();
}

interface Readback {
  readonly directories: readonly BigIntStats[];
  readonly files: readonly BigIntStats[];
  readonly digest: string;
  readonly manifestHash: string;
  readonly keyHash: string;
  readonly runtime: ValidatedActualRuntime;
  readonly context: z.infer<typeof contextSchema> | null;
}
export interface FullRestorePreview {
  readonly createdAt: string;
  readonly sizeBytes: number;
  readonly appStatePartitions: number;
  readonly scope: 'all_actual_and_personal_budget';
}
interface Verified { readonly readback: Readback; readonly preview: FullRestorePreview }
interface Binding extends Verified { readonly root: string; readonly lease: unknown; readonly archiveName: string; readonly expires: number }
declare const confirmationBrand: unique symbol;
export interface SyntheticFullRestoreConfirmation { readonly [confirmationBrand]: true }
const confirmations = new WeakMap<object, Binding>();

async function assertSyntheticRoot(root: string, handles: FileHandle[]): Promise<PrivateDirectory> {
  if (process.platform !== 'linux' || dirname(root) !== await realpath(tmpdir()) ||
      !/^pb-full-restore-preflight-[A-Za-z0-9]{6}$/u.test(basename(root))) throw unavailable();
  return privateDirectory(root, root, handles);
}

async function copyCiphertext(source: PrivateFile, path: string): Promise<string> {
  const destination = await open(path, 'wx', 0o600);
  const hash = createHash('sha256');
  let size = 0n;
  try {
    for await (const chunk of source.handle.createReadStream({ start: 0, end: Number(source.info.size) - 1, autoClose: false })) {
      size += BigInt(chunk.length);
      hash.update(chunk);
      const { bytesWritten } = await destination.write(chunk);
      if (bytesWritten !== chunk.length) throw unavailable();
    }
    if (size !== source.info.size) throw unavailable();
  } finally { await destination.close(); }
  await verifyPrivateFile(source);
  return hash.digest('hex');
}

async function digestSource(source: PrivateFile): Promise<string> {
  const hash = createHash('sha256');
  let size = 0n;
  for await (const chunk of source.handle.createReadStream({ start: 0, end: Number(source.info.size) - 1, autoClose: false })) {
    hash.update(chunk); size += BigInt(chunk.length);
  }
  if (size !== source.info.size) throw unavailable();
  await verifyPrivateFile(source);
  return hash.digest('hex');
}
async function recheckSourceBytes(archive: PrivateFile, sidecar: PrivateFile, key: PrivateFile, name: string, digest: string, originalKey: Buffer): Promise<void> {
  if (await digestSource(archive) !== digest) throw unavailable();
  exactSidecar(await readPrivateBytes(sidecar), name, digest);
  const reread = await readPrivateBytes(key);
  try { if (!reread.equals(originalKey)) throw unavailable(); }
  finally { reread.fill(0); }
}

function exactSidecar(bytes: Buffer, name: string, digest: string): void {
  if (!bytes.equals(Buffer.from(checksumSidecarContents(name, digest)))) throw unavailable();
}
function sameReadback(a: Readback, b: Readback): boolean {
  return a.directories.length === b.directories.length && a.files.length === b.files.length &&
    a.directories.every((info, index) => sameIdentity(info, b.directories[index]!)) &&
    a.files.every((info, index) => sameFile(info, b.files[index]!)) &&
    a.digest === b.digest && a.manifestHash === b.manifestHash && a.keyHash === b.keyHash &&
    JSON.stringify(a.runtime) === JSON.stringify(b.runtime) && JSON.stringify(a.context) === JSON.stringify(b.context);
}

type ReviewAuthority = { readonly kind: 'synthetic'; readonly archiveName: string } |
  { readonly kind: 'completed'; readonly snapshot: CompletedSnapshot } |
  { readonly kind: 'retired'; readonly snapshot: CompletedSnapshot; readonly retiredProof: unknown };
interface ReviewContext {
  readonly directories: readonly PrivateDirectory[];
  readonly files: readonly PrivateFile[];
  readonly context: Readback['context'];
}
async function syntheticContext(hardened: PrivateDirectory, fixtureRoot: PrivateDirectory, handles: FileHandle[]): Promise<ReviewContext> {
  const fixture = await openPrivateFile(join(fdPath(hardened.handle), marker), 128n, handles);
  if ((await readPrivateBytes(fixture)).toString('utf8') !== 'personal-budget-synthetic-full-restore-preflight-v1\n') throw unavailable();
  const contextFile = await openPrivateFile(join(fdPath(hardened.handle), contextName), 512n, handles);
  const context = contextSchema.parse(JSON.parse((await readPrivateBytes(contextFile)).toString('utf8')) as unknown);
  return { directories: [fixtureRoot], files: [fixture, contextFile], context };
}

const unresolvedPrefixes = ['.full-restore-review-', '.backup-stage-', '.backup-work-', '.personal-budget-restore-stage-'] as const;
function isUnresolvedStage(name: string): boolean {
  return unresolvedPrefixes.some(prefix => name.startsWith(prefix));
}
async function assertCompletedWorkspacesClear(parents: MaintenanceParents, backups: PrivateDirectory, scratch?: PrivateDirectory): Promise<void> {
  // Ignore only this exact positively owned scratch, never an arbitrary name.
  if (scratch) await verifyDirectory(scratch);
  const ownScratch = scratch ? basename(scratch.canonical) : null;
  if ((await listBoundedNames(parents.hardened, 256)).some(name => name !== ownScratch && isUnresolvedStage(name)) ||
      (await listBoundedNames(backups, 10_000)).some(isUnresolvedStage)) throw new RetainedReviewScratchError();
}

async function verifyCompletedWorkspacesAfterCleanup(root: string, lease: unknown, readback: Readback): Promise<void> {
  const handles: FileHandle[] = [];
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const backups = await privateDirectory(join(fdPath(parents.hardened.handle), 'backups'), join(parents.hardened.canonical, 'backups'), handles);
    const directories = [parents.local.info, parents.hardened.info, backups.info];
    if (readback.directories.length !== directories.length || directories.some((info, index) => !sameIdentity(info, readback.directories[index]!))) throw unavailable();
    await assertCompletedWorkspacesClear(parents, backups);
    await verifyRotationScope(root, lease, parents, [backups]);
  } finally { await closeRotationHandles(handles); }
}

async function verifyJournalAuthority(root: string, lease: unknown, authority: ReviewAuthority): Promise<void> {
  if (authority.kind === 'completed') await verifyCompletedSnapshot(root, lease, authority.snapshot);
  else if (authority.kind === 'retired') await verifyRetiredHistory(root, lease, authority.retiredProof, authority.snapshot);
}

async function verifyAuthority(root: string, lease: unknown, authority: ReviewAuthority) {
  const completed = authority.kind === 'synthetic' ? null : authority.snapshot;
  await verifyJournalAuthority(root, lease, authority);
  const expected = completed?.record.archive;
  const archiveName = authority.kind === 'synthetic' ? authority.archiveName : expected?.name ?? '';
  if (completed && (!expected?.digest || !expected.manifestHash)) throw unavailable();
  if (!isCanonicalBackupArchiveName(archiveName)) throw unavailable();
  return { completed, expected, archiveName };
}

async function openReviewInputs(root: string, lease: unknown, authority: ReviewAuthority, handles: FileHandle[]) {
  const { completed, expected, archiveName } = await verifyAuthority(root, lease, authority);
  const fixtureRoot = authority.kind === 'synthetic' ? await assertSyntheticRoot(root, handles) : null;
  const parents = await openMaintenanceParents(root, lease, handles);
  const review = fixtureRoot ? await syntheticContext(parents.hardened, fixtureRoot, handles)
    : { directories: [], files: [], context: null };
  // A prior interrupted or uncertain scratch is not ours to retire or reuse.
  if (!completed && (await listBoundedNames(parents.hardened, 256)).some(name => name.startsWith('.full-restore-review-'))) throw new RetainedReviewScratchError();
  const runtime = await resolveApprovedRuntimeForHost(root);
  if (completed && (completed.record.imageId !== runtime.identity.imageId || completed.record.platform !== runtime.identity.platform)) throw unavailable();
  const backups = await privateDirectory(join(fdPath(parents.hardened.handle), 'backups'), join(parents.hardened.canonical, 'backups'), handles);
  if (completed) await assertCompletedWorkspacesClear(parents, backups);
  const filePath = join(fdPath(backups.handle), archiveName);
  const archive = await openPrivateFile(filePath, completed ? BigInt(Number.MAX_SAFE_INTEGER) : maxCipherBytes, handles);
  const sidecar = await openPrivateFile(filePath + '.sha256', 4096n, handles);
  const key = await openPrivateFile(join(fdPath(parents.hardened.handle), 'backup-key.bin'), 32n, handles);
  if (key.info.size !== 32n) throw unavailable();
  return { completed, expected, archiveName, parents, review, runtime, backups, archive, sidecar, key };
}

async function verifyExtracted(root: string, copy: string, keyBytes: Buffer, scratch: PrivateDirectory, runtime: ValidatedActualRuntime, completed: CompletedSnapshot | null, expectedManifestHash: string | null | undefined) {
  const extracted = await extractAndValidateBackup(root, copy, keyBytes, scratch.canonical, completed ? 'completed-archive' : true);
  if (extracted.manifest.schemaVersion !== 4) throw unavailable();
  assertMatchingBackupRuntime(extracted.manifest.actualServerData.runtime, runtime.identity);
  await assertHardenedDataDirectory(join(extracted.bundle, 'actual-server-data'), false);
  const manifestHash = createHash('sha256').update(await readFile(join(extracted.bundle, 'backup-manifest.json'))).digest('hex');
  if (completed && manifestHash !== expectedManifestHash) throw unavailable();
  return { extracted, manifestHash };
}

async function authenticate(root: string, lease: unknown, authority: ReviewAuthority): Promise<Verified> {
  const handles: FileHandle[] = [];
  let scratch: PrivateDirectory | undefined;
  let createdScratch = false;
  let keyBytes: Buffer | undefined;
  try {
    const {completed, expected, archiveName, parents, review, runtime, backups, archive, sidecar, key} =
      await openReviewInputs(root, lease, authority, handles);
    keyBytes = await readPrivateBytes(key);
    const sources = [...review.files, archive, sidecar, key];
    const directories = [...review.directories, backups];
    await verifyRotationScope(root, lease, parents, directories);
    // Conservative scratch allocation bound: ciphertext, authenticated compressed
    // plaintext, expanded tree and headroom. Never reserve or write to live data.
    const space = await statfs(fdPath(parents.hardened.handle), { bigint: true });
    const required = completed ? archive.info.size * 2n + 16n * 1024n * 1024n : 384n * 1024n * 1024n;
    if (space.bavail * space.bsize < required) throw unavailable();
    const created = await mkdtemp(join(fdPath(parents.hardened.handle), '.full-restore-review-'));
    createdScratch = true;
    const canonical = join(parents.hardened.canonical, basename(created));
    scratch = await privateDirectory(created, canonical, handles);
    const copy = join(scratch.canonical, archiveName);
    const digest = await copyCiphertext(archive, copy);
    if (completed && digest !== expected?.digest) throw unavailable();
    const sidecarBytes = await readPrivateBytes(sidecar);
    exactSidecar(sidecarBytes, archiveName, digest);
    await writeFile(copy + '.sha256', sidecarBytes, { flag: 'wx', mode: 0o600 });
    await verifyRotationScope(root, lease, parents, [...directories, scratch]);

    const { extracted, manifestHash } = await verifyExtracted(root, copy, keyBytes, scratch, runtime, completed, expected?.manifestHash);
    if (completed) {
      await assertCompletedWorkspacesClear(parents, backups, scratch);
      await verifyJournalAuthority(root, lease, authority);
    }
    // Re-check the exact identities after authentication, not merely a name or
    // checksum label. The fixture context is synthetic, never live owner proof.
    await recheckSourceBytes(archive, sidecar, key, archiveName, digest, keyBytes);
    for (const source of sources) await verifyPrivateFile(source);
    if (JSON.stringify(await resolveApprovedRuntimeForHost(root)) !== JSON.stringify(runtime)) throw unavailable();
    await verifyRotationScope(root, lease, parents, [...directories, scratch]);
    const preview: FullRestorePreview = Object.freeze({
      createdAt: new Date(extracted.manifest.createdAt).toISOString(),
      sizeBytes: Number(archive.info.size), appStatePartitions: extracted.manifest.personalBudgetState.budgets!.length,
      scope: 'all_actual_and_personal_budget',
    });
    return { preview, readback: { directories: [parents.local.info, parents.hardened.info, ...directories.map(item => item.info)],
      files: sources.map(source => source.info), digest, manifestHash, keyHash: createHash('sha256').update(keyBytes).digest('hex'), runtime, context: review.context } };
  } finally {
    keyBytes?.fill(0);
    let retained = createdScratch && !scratch;
    // Only remove this exact newly created private scratch; preserve an
    // unknown/replaced path instead of deleting it by prefix or guess.
    if (scratch) {
      try {
        await verifyDirectory(scratch);
        await rm(scratch.canonical, { recursive: true, force: false });
      } catch { retained = true; }
    }
    try { await closeRotationHandles(handles); }
    finally { if (retained) throw new RetainedReviewScratchError(); }
  }
}

/** Internal synthetic preview, never accepts a path or a browser-selected name. */
export async function prepareSyntheticFullRestorePreview(root: string, lease: unknown, archiveName: string): Promise<{
  readonly preview: FullRestorePreview; readonly confirmation: SyntheticFullRestoreConfirmation;
}> {
  try {
    const verified = await authenticate(root, lease, {kind:'synthetic',archiveName});
    const confirmation = Object.freeze(Object.create(null)) as SyntheticFullRestoreConfirmation;
    confirmations.set(confirmation, { ...verified, root, lease, archiveName, expires: performance.now() + expiryMs });
    return { preview: verified.preview, confirmation };
  } catch (error) { throw reviewError(error); }
}

/** Read-only reauthentication and single-use consumption; deliberately performs no restore. */
export async function consumeSyntheticFullRestorePreview(root: string, lease: unknown, confirmation: unknown): Promise<FullRestorePreview> {
  const binding = confirmation && typeof confirmation === 'object' ? confirmations.get(confirmation) : undefined;
  if (!binding) throw unavailable();
  confirmations.delete(confirmation as object);
  if (binding.root !== root || binding.lease !== lease) throw unavailable();
  try {
    if (performance.now() >= binding.expires) throw unavailable();
    const checked = await authenticate(root, lease, {kind:'synthetic',archiveName:binding.archiveName});
    if (!sameReadback(binding.readback, checked.readback) || performance.now() >= binding.expires) throw unavailable();
    return checked.preview;
  } catch (error) { throw reviewError(error); }
}

declare const completedArchiveBrand: unique symbol;
export interface CompletedArchiveAuthentication { readonly [completedArchiveBrand]: true }
interface CompletedArchiveBinding { readonly root: string; readonly lease: unknown; readonly snapshot: CompletedSnapshot; readonly readback: Readback }
const completedArchiveProofs = new WeakMap<object, CompletedArchiveBinding>();

/** Internal readback only: does not prove a running owner or authorize any mutation.
 * The name and digests can come only from an exact, live opaque journal snapshot.
 * Production issuance of that snapshot/owner evidence is intentionally separate.
 */
export async function authenticateCompletedArchive(root: string, lease: unknown, snapshot: CompletedSnapshot): Promise<CompletedArchiveAuthentication> {
  try {
    const verified = await authenticate(root, lease, { kind: 'completed', snapshot });
    await verifyCompletedWorkspacesAfterCleanup(root, lease, verified.readback);
    await verifyCompletedSnapshot(root, lease, snapshot);
    const capability = Object.freeze(Object.create(null)) as CompletedArchiveAuthentication;
    completedArchiveProofs.set(capability, { root, lease, snapshot, readback: verified.readback });
    return capability;
  } catch (error) { throw reviewError(error); }
}

/** Reauthenticate before a further action while the same completed snapshot remains active. */
export async function reauthenticateCompletedArchive(root: string, lease: unknown, proof: unknown, expectedSnapshot: CompletedSnapshot): Promise<void> {
  const binding = proof && typeof proof === 'object' ? completedArchiveProofs.get(proof) : undefined;
  if (!binding || binding.root !== root || binding.lease !== lease || binding.snapshot !== expectedSnapshot) throw unavailable();
  try {
    const verified = await authenticate(root, lease, { kind: 'completed', snapshot: binding.snapshot });
    await verifyCompletedWorkspacesAfterCleanup(root, lease, verified.readback);
    await verifyCompletedSnapshot(root, lease, binding.snapshot);
    if (!sameReadback(binding.readback, verified.readback)) throw unavailable();
  } catch (error) { throw reviewError(error); }
}

/** Read-only reauthentication after exact retirement. Both opaque proofs must
 * bind the same original snapshot object and current lease. The retirement
 * verifier checks the retained original chain and active absence, and for
 * approved production snapshots revalidates the live fenced owner authority.
 * This never opens the fence, creates a new intent or deletes prior history.
 */
export async function reauthenticateRetiredCompletedArchive(root: string, lease: unknown, proof: unknown, expectedSnapshot: CompletedSnapshot, retiredProof: unknown): Promise<void> {
  const binding = proof && typeof proof === 'object' ? completedArchiveProofs.get(proof) : undefined;
  if (!binding || binding.root !== root || binding.lease !== lease || binding.snapshot !== expectedSnapshot) throw unavailable();
  try {
    const authority: ReviewAuthority = { kind: 'retired', snapshot: binding.snapshot, retiredProof };
    const verified = await authenticate(root, lease, authority);
    await verifyCompletedWorkspacesAfterCleanup(root, lease, verified.readback);
    await verifyJournalAuthority(root, lease, authority);
    if (!sameReadback(binding.readback, verified.readback)) throw unavailable();
  } catch (error) { throw reviewError(error); }
}

/** Final source-only guard after an awaited owner-readiness check. The exact
 * original key fingerprint remains private to the opaque proof. No scratch,
 * extraction, user paths, callback or journal mutation is performed here.
 */
export async function recheckCompletedArchiveSources(root: string, lease: unknown, proof: unknown, expectedSnapshot: CompletedSnapshot, retiredProof?: unknown): Promise<void> {
  const binding = proof && typeof proof === 'object' ? completedArchiveProofs.get(proof) : undefined;
  if (!binding || binding.root !== root || binding.lease !== lease || binding.snapshot !== expectedSnapshot) throw unavailable();
  const authority: ReviewAuthority = retiredProof === undefined ? { kind: 'completed', snapshot: binding.snapshot }
    : { kind: 'retired', snapshot: binding.snapshot, retiredProof };
  const handles: FileHandle[] = [];
  let keyBytes: Buffer | undefined;
  try {
    const { parents, backups, archive, sidecar, key, archiveName, runtime } = await openReviewInputs(root, lease, authority, handles);
    const files = [archive, sidecar, key];
    const digest = await digestSource(archive);
    exactSidecar(await readPrivateBytes(sidecar), archiveName, digest);
    keyBytes = await readPrivateBytes(key);
    const observed: Readback = {
      directories: [parents.local.info, parents.hardened.info, backups.info],
      files: files.map(file => file.info), digest,
      manifestHash: binding.readback.manifestHash, keyHash: createHash('sha256').update(keyBytes).digest('hex'),
      runtime, context: null,
    };
    if (!sameReadback(binding.readback, observed)) throw unavailable();
    await assertCompletedWorkspacesClear(parents, backups);
    for (const file of files) await verifyPrivateFile(file);
    await verifyRotationScope(root, lease, parents, [backups]);
  } catch (error) { throw reviewError(error); }
  finally { keyBytes?.fill(0); await closeRotationHandles(handles); }
}
