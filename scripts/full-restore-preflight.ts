import { createHash } from 'node:crypto';
import { mkdtemp, rm, statfs, writeFile, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { assertApprovedRuntimeOwnerLease, type ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import type { BackupRestorationReservation } from '../services/api/src/backup-restoration.js';
import { verifyCompletedSnapshot, type CompletedSnapshot } from './maintenance-journal-history.js';
import type { SyntheticRestoreInstallationWitness } from './synthetic-restore-installation.js';
import { RetainedReviewScratchError, assertCompletedWorkspacesClear, verifyCompletedWorkspacesAfterCleanup,verifyExtracted } from './canonical-archive-workspace.js';
import { copyCiphertext, recheckSourceBytes, exactSidecar, fileEvidence, sameReadback, openFixedArchivePair, observeFixedArchiveReadback, type Readback, type CanonicalArchiveFileIdentity } from './canonical-archive-source.js';
import { verifyApprovedHeldArchivePair,verifyApprovedHeldMovementArchivePair,type RestoreMovementArchiveReadback } from './approved-restore-pair-readback.js';
import { openReviewInputs, verifyReadbackAuthority,verifySyntheticArchivePairSources,type ReviewAuthority } from './canonical-archive-inputs.js';
import type { PhysicalStageWitness } from './physical-restore-stage.js';
import { verifyRehearsal,verifyCanonicalStage,type CanonicalStageRequest } from './canonical-private-rehearsal.js';
import { resolveApprovedRuntimeForHost } from './actual-runtime-preflight.js';
import {
  closeRotationHandles, fdPath, openMaintenanceParents, privateDirectory,
  readPrivateBytes, verifyDirectory, verifyPrivateFile, verifyRotationScope,
  type PrivateDirectory,
} from './maintenance-rotation-files.js';

// The synthetic confirmation is limited to disposable fixtures. Approved
// selected-source readback below authenticates bytes, not a restore authority.
const expiryMs = 120_000;
const unavailable = () => new Error('Full restore review unavailable. Preserve the archive, checksum and original key; no restore was attempted.');
function reviewError(error: unknown): Error {
  return error instanceof RetainedReviewScratchError ? error : unavailable();
}

export interface FullRestorePreview {
  readonly createdAt: string;
  readonly sizeBytes: number;
  readonly appStatePartitions: number;
  readonly scope: 'all_actual_and_personal_budget';
}
interface Verified { readonly readback: Readback; readonly preview: FullRestorePreview; readonly installationWitness?: SyntheticRestoreInstallationWitness }
interface Binding extends Verified { readonly root: string; readonly lease: unknown; readonly archiveName: string; readonly expires: number }
declare const confirmationBrand: unique symbol;
export interface SyntheticFullRestoreConfirmation { readonly [confirmationBrand]: true }
const confirmations = new WeakMap<object, Binding>();

async function authenticate(root: string, lease: unknown, authority: ReviewAuthority, rehearsal?: Binding, stage?: CanonicalStageRequest): Promise<Verified> {
  const handles: FileHandle[] = [];
  let scratch: PrivateDirectory | undefined;
  let createdScratch = false;
  let keyBytes: Buffer | undefined;
  try {
    const {completed, expected, archiveName, bounded, parents, review, runtime, backups, archive, sidecar, key} =
      await openReviewInputs(root, lease, authority, handles);
    keyBytes = await readPrivateBytes(key);
    const sources = [...review.files, archive, sidecar, key];
    const directories = [...review.directories, backups];
    await verifyRotationScope(root, lease, parents, directories);
    // Conservative scratch allocation bound: ciphertext, authenticated compressed
    // plaintext, expanded tree and headroom. Never reserve or write to live data.
    const space = await statfs(fdPath(parents.hardened.handle), { bigint: true });
    const required = bounded ? archive.info.size * 2n + 16n * 1024n * 1024n : 384n * 1024n * 1024n;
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

    const { extracted, manifestHash } = await verifyExtracted(root, copy, keyBytes, scratch, runtime, bounded, expected?.manifestHash);
    if (bounded) {
      await assertCompletedWorkspacesClear(parents, backups, scratch);
      await verifyReadbackAuthority(root, lease, authority);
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
    const readback:Readback = { directories: [parents.local.info, parents.hardened.info, ...directories.map(item => item.info)],
      files: sources.map(source => source.info), digest, manifestHash, keyHash: createHash('sha256').update(keyBytes).digest('hex'), runtime, context: review.context };
    if(stage)await verifyCanonicalStage(root,lease,authority,stage,{readback,extracted,scratch,archive,sidecar,key,archiveName,digest,keyBytes,sources,runtime,parents,directories,backups});
    if (!rehearsal) return {preview,readback};
    const installationWitness=await verifyRehearsal(root,lease,authority,rehearsal,{readback,extracted,scratch,archive,sidecar,key,archiveName,digest,keyBytes,sources,runtime,parents,directories,backups});
    return {preview,readback,installationWitness};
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

function consumeSyntheticBinding(root:string,lease:unknown,confirmation:unknown):Binding{
  const binding=confirmation&&typeof confirmation==='object'?confirmations.get(confirmation):undefined;
  if(!binding)throw unavailable();
  confirmations.delete(confirmation as object);
  if(binding.root!==root||binding.lease!==lease)throw unavailable();
  return binding;
}

/** Read-only reauthentication and single-use consumption; deliberately performs no restore. */
export async function consumeSyntheticFullRestorePreview(root: string, lease: unknown, confirmation: unknown): Promise<FullRestorePreview> {
  const binding=consumeSyntheticBinding(root,lease,confirmation);
  try {
    if (performance.now() >= binding.expires) throw unavailable();
    const checked = await authenticate(root, lease, {kind:'synthetic',archiveName:binding.archiveName});
    if (!sameReadback(binding.readback, checked.readback) || performance.now() >= binding.expires) throw unavailable();
    return checked.preview;
  } catch (error) { throw reviewError(error); }
}

/** Consume the exact synthetic review and verify staged installation bytes
 * wholly within owned private scratch. No live restore, production safety
 * archive or restart is authorized here. */
export async function rehearseSyntheticFullRestoreInstallation(root:string,lease:unknown,confirmation:unknown):Promise<SyntheticRestoreInstallationWitness>{
  const binding=consumeSyntheticBinding(root,lease,confirmation);
  try{
    if(performance.now()>=binding.expires)throw unavailable();
    const checked=await authenticate(root,lease,{kind:'synthetic',archiveName:binding.archiveName},binding);
    if(!checked.installationWitness)throw unavailable();
    return checked.installationWitness;
  }catch(error){throw reviewError(error);}
}

/** Fixture-only entrypoint exercises the same private canonical staging
 * transformation. It owns no production or live installation authority. */
export async function rehearseSyntheticCanonicalRestoreStage(root:string,lease:unknown,confirmation:unknown):Promise<void>{
  const binding=consumeSyntheticBinding(root,lease,confirmation);
  try{
    if(performance.now()>=binding.expires)throw unavailable();
    const verified=await authenticate(root,lease,{kind:'synthetic',archiveName:binding.archiveName},undefined,{kind:'synthetic',binding});
    if(!sameReadback(binding.readback,verified.readback)||performance.now()>=binding.expires)throw unavailable();
  }catch(error){throw reviewError(error);}
}

export type SyntheticArchiveFileIdentity=CanonicalArchiveFileIdentity;
export interface SyntheticRestoreArchiveEvidence {
  readonly archiveName:string;readonly digest:string;readonly manifestHash:string;
  readonly archive:SyntheticArchiveFileIdentity;readonly sidecar:SyntheticArchiveFileIdentity;readonly key:SyntheticArchiveFileIdentity;
  readonly contextFile:SyntheticArchiveFileIdentity;readonly contextHash:string;readonly bootId:string;
  readonly imageId:string;readonly platform:'linux/amd64'|'linux/arm64';
}
/** Private evidence for the synthetic journal only. Reauthenticates the
 * exact opaque review without consuming it; no path or key bytes are returned. */
export async function readSyntheticRestoreArchiveEvidence(root:string,lease:unknown,confirmation:unknown):Promise<SyntheticRestoreArchiveEvidence>{
  const binding=confirmation&&typeof confirmation==='object'?confirmations.get(confirmation):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||performance.now()>=binding.expires)throw unavailable();
  try{
    const checked=await authenticate(root,lease,{kind:'synthetic',archiveName:binding.archiveName});
    const {readback}=checked;
    if(!sameReadback(binding.readback,readback)||!readback.context||readback.files.length!==5||performance.now()>=binding.expires)throw unavailable();
    const [contextFile,archive,sidecar,key]=readback.files.slice(1);
    return Object.freeze({archiveName:binding.archiveName,digest:readback.digest,manifestHash:readback.manifestHash,
      archive:fileEvidence(archive!),sidecar:fileEvidence(sidecar!),key:fileEvidence(key!),contextFile:fileEvidence(contextFile!),
      contextHash:readback.context.contextHash,bootId:readback.context.bootId,
      imageId:readback.runtime.identity.imageId,platform:readback.runtime.identity.platform});
  }catch(error){throw reviewError(error);}
}

/** Source-only final readback after independent full AEAD authentication.
 * Both opaque reviews remain descriptor-anchored until all hashes, sidecars
 * and context/key identities are checked. This is not a new decryption or
 * an atomic guarantee against unrelated processes outside the runtime lease. */
export async function assertSyntheticRestoreArchivePair(root:string,lease:unknown,selected:unknown,safety:unknown):Promise<void>{
  try{
    const bindings=[selected,safety].map(token=>token&&typeof token==='object'?confirmations.get(token):undefined);
    if(bindings.some(binding=>!binding||binding.root!==root||binding.lease!==lease||performance.now()>=binding.expires)||
      bindings[0]!.archiveName===bindings[1]!.archiveName)throw unavailable();
    await verifySyntheticArchivePairSources(root,lease,bindings as Binding[]);
  }catch(error){throw reviewError(error);}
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
    await verifyReadbackAuthority(root, lease, authority);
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
  await recheckExactReadbackSources(root, lease, authority, binding.readback);

}

async function recheckExactReadbackSources(root: string, lease: unknown, authority: ReviewAuthority, expectedReadback: Readback): Promise<void> {
  const handles: FileHandle[] = [];
  try {
    const { parents, backups, archive, sidecar, key, archiveName, runtime } = await openReviewInputs(root, lease, authority, handles);
    const files=[archive,sidecar,key];
    const observed=await observeFixedArchiveReadback(parents,backups,files,archiveName,runtime,expectedReadback.manifestHash);
    if (!sameReadback(expectedReadback, observed)) throw unavailable();
    await assertCompletedWorkspacesClear(parents, backups);
    for (const file of files) await verifyPrivateFile(file);
    await verifyRotationScope(root, lease, parents, [backups]);
  } catch (error) { throw reviewError(error); }
  finally { await closeRotationHandles(handles); }
}

declare const approvedSelectedReadbackBrand: unique symbol;
/** Byte authentication only; not a selected-budget or restore commit permit. */
export interface ApprovedSelectedArchiveReadback { readonly [approvedSelectedReadbackBrand]: true }
export type SelectedArchiveReadbackPreview = Pick<FullRestorePreview, 'createdAt' | 'sizeBytes' | 'scope'>;
type ApprovedOwnerRecord = Awaited<ReturnType<typeof assertApprovedRuntimeOwnerLease>>;
interface ApprovedOwnerEvidence { readonly record: ApprovedOwnerRecord; readonly identity: string }
interface ApprovedSelectedBinding extends Binding { readonly ownerBootId: string; readonly owner: ApprovedOwnerEvidence }
const approvedSelectedReadbacks = new WeakMap<object, ApprovedSelectedBinding>();

function safeSelectedPreview(preview: FullRestorePreview): SelectedArchiveReadbackPreview {
  return Object.freeze({ createdAt: preview.createdAt, sizeBytes: preview.sizeBytes, scope: preview.scope });
}

async function observeApprovedOwner(root: string, lease: unknown, ownerBootId: string): Promise<ApprovedOwnerEvidence> {
  const record = await assertApprovedRuntimeOwnerLease(root, lease, ownerBootId);
  return { record, identity: JSON.stringify(record) };
}
function sameApprovedOwner(expected: ApprovedOwnerEvidence, observed: ApprovedOwnerEvidence): boolean {
  // The actual owner lease verifier returns the same internal owner record
  // object across temporary leases of that owner, never a caller's clone.
  return expected.record === observed.record && expected.identity === observed.identity;
}
async function authenticateApprovedSelection(root: string, lease: unknown, ownerBootId: string, archiveName: string, expectedOwner?: ApprovedOwnerEvidence) {
  const owner = await observeApprovedOwner(root, lease, ownerBootId);
  if (expectedOwner && !sameApprovedOwner(expectedOwner, owner)) throw unavailable();
  const authority: ReviewAuthority = { kind: 'selected-readback', archiveName, ownerBootId };
  const verified = await authenticate(root, lease, authority);
  await verifyCompletedWorkspacesAfterCleanup(root, lease, verified.readback);
  if (!sameApprovedOwner(owner, await observeApprovedOwner(root, lease, ownerBootId))) throw unavailable();
  return { verified, owner };
}

/** Crypto-only observation of a fixed inventory member under a live
 * owner lease. Not an IPC/HTTP or restore commit authority. */
export async function prepareApprovedSelectedArchiveReadback(root: string, lease: unknown, ownerBootId: string, archiveName: string): Promise<{
  readonly preview: SelectedArchiveReadbackPreview; readonly readback: ApprovedSelectedArchiveReadback;
}> {
  try {
    const { verified, owner } = await authenticateApprovedSelection(root, lease, ownerBootId, archiveName);
    const readback = Object.freeze(Object.create(null)) as ApprovedSelectedArchiveReadback;
    approvedSelectedReadbacks.set(readback, { ...verified, root, lease, ownerBootId, owner, archiveName, expires: performance.now() + expiryMs });
    return { preview: safeSelectedPreview(verified.preview), readback };
  } catch (error) { throw reviewError(error); }
}

/** Consume this byte observation once, under the exact original production
 * lease. Full reauthentication is deliberately read-only and does not attest
 * that a prior mandatory safety copy occurred, or authorize an install.
 */
export async function consumeApprovedSelectedArchiveReadback(root: string, lease: unknown, ownerBootId: string, proof: unknown): Promise<SelectedArchiveReadbackPreview> {
  const binding = proof && typeof proof === 'object' ? approvedSelectedReadbacks.get(proof) : undefined;
  if (!binding) throw unavailable();
  approvedSelectedReadbacks.delete(proof as object);
  if (binding.root !== root || binding.lease !== lease || binding.ownerBootId !== ownerBootId) throw unavailable();
  try {
    if (performance.now() >= binding.expires) throw unavailable();
    const { verified: checked } = await authenticateApprovedSelection(root, lease, ownerBootId, binding.archiveName, binding.owner);
    if (!sameReadback(binding.readback, checked.readback) || performance.now() >= binding.expires) throw unavailable();
    return safeSelectedPreview(checked.preview);
  } catch (error) { throw reviewError(error); }
}

declare const approvedSelectedReceiptBrand: unique symbol;
declare const approvedSelectedContinuityBrand: unique symbol;
/** Parent-held review evidence only, not a wire token or mutation permit. */
export interface ApprovedSelectedSourceReceipt { readonly [approvedSelectedReceiptBrand]: true }
/** Ciphertext continuity bound to the exact fresh owner lease, not restore authorization. */
export interface ApprovedSelectedSourceContinuity { readonly [approvedSelectedContinuityBrand]: true }
const approvedSelectedReceipts = new WeakMap<object, ApprovedSelectedBinding>();
const approvedSelectedContinuities = new WeakMap<object, ApprovedSelectedBinding>();

/** Issue a private byte observation for a future, different owner lease.
 * The selected member is obtained from the fixed inventory, not from a path
 * or caller-provided digest/manifest. The parent still owes real current
 * context, consent and restore-operation/safety-copy authorities.
 */
export async function prepareApprovedSelectedSourceReceipt(root: string, lease: unknown, ownerBootId: string, archiveName: string): Promise<{
  readonly preview: SelectedArchiveReadbackPreview; readonly receipt: ApprovedSelectedSourceReceipt;
}> {
  try {
    const { verified, owner } = await authenticateApprovedSelection(root, lease, ownerBootId, archiveName);
    const receipt = Object.freeze(Object.create(null)) as ApprovedSelectedSourceReceipt;
    approvedSelectedReceipts.set(receipt, { ...verified, root, lease, ownerBootId, owner, archiveName, expires: performance.now() + expiryMs });
    return { preview: safeSelectedPreview(verified.preview), receipt };
  } catch (error) { throw reviewError(error); }
}

/** Consume the receipt once, on a fresh actual approved lease of the SAME
 * owner. Reauthenticate the whole original v4 source; never accept an
 * ordinary lease, synthetic proof or caller-supplied path/hash.
 */
export async function redeemApprovedSelectedSourceReceipt(root: string, lease: unknown, ownerBootId: string, receipt: unknown): Promise<ApprovedSelectedSourceContinuity> {
  const binding = receipt && typeof receipt === 'object' ? approvedSelectedReceipts.get(receipt) : undefined;
  if (!binding) throw unavailable();
  approvedSelectedReceipts.delete(receipt as object);
  if (binding.root !== root || binding.lease === lease || binding.ownerBootId !== ownerBootId) throw unavailable();
  try {
    if (performance.now() >= binding.expires) throw unavailable();
    const { verified, owner } = await authenticateApprovedSelection(root, lease, ownerBootId, binding.archiveName, binding.owner);
    if (!sameReadback(binding.readback, verified.readback) || performance.now() >= binding.expires) throw unavailable();
    const proof = Object.freeze(Object.create(null)) as ApprovedSelectedSourceContinuity;
    // The short review TTL ends at redemption; only the exact live operation
    // lease can subsequently recheck, including after a long safety copy.
    approvedSelectedContinuities.set(proof, { ...binding, ...verified, lease, owner });
    return proof;
  } catch (error) { throw reviewError(error); }
}

/** Final source-only guard on the exact redeemed lease; use after the parent
 * verifies the mandatory distinct safety archive and current restore-operation
 * authority. This observes bytes only, not whether that other operation ran.
 * It cannot grant an installer capability or retry permission.
 */
export async function recheckApprovedSelectedSourceBytes(root: string, lease: unknown, ownerBootId: string, proof: unknown): Promise<void> {
  const binding = proof && typeof proof === 'object' ? approvedSelectedContinuities.get(proof) : undefined;
  if (!binding || binding.root !== root || binding.lease !== lease || binding.ownerBootId !== ownerBootId) throw unavailable();
  try {
    if (!sameApprovedOwner(binding.owner, await observeApprovedOwner(root, lease, ownerBootId))) throw unavailable();
    const authority: ReviewAuthority = { kind: 'selected-readback', archiveName: binding.archiveName, ownerBootId };
    await recheckExactReadbackSources(root, lease, authority, binding.readback);
  } catch (error) {
    // An uncertain or changed source cannot be made valid again by retry.
    approvedSelectedContinuities.delete(proof as object);
    throw reviewError(error);
  }
}

/** Parent-only wire projection; no key material or restore authority. */
export async function describeApprovedSelectedSourceReceipt(root:string,lease:unknown,ownerBootId:string,receipt:unknown):Promise<BackupRestorationReservation['source']>{
  const b=receipt&&typeof receipt==='object'?approvedSelectedReceipts.get(receipt):undefined;
  if(!b||b.root!==root||b.lease!==lease||b.ownerBootId!==ownerBootId||performance.now()>=b.expires)throw unavailable();
  try{
    if(!sameApprovedOwner(b.owner,await observeApprovedOwner(root,lease,ownerBootId)))throw unavailable();
    await recheckExactReadbackSources(root,lease,{kind:'selected-readback',archiveName:b.archiveName,ownerBootId},b.readback);
    if(performance.now()>=b.expires||b.readback.files.length!==3)throw unavailable();
    const [archive,sidecar]=b.readback.files;
    return Object.freeze({source:Object.freeze({label:b.archiveName,archive:fileEvidence(archive!),sidecar:fileEvidence(sidecar!)}),
      createdAt:b.preview.createdAt,sizeBytes:b.preview.sizeBytes,schemaVersion:4,verification:'authenticated_same_approved_runtime',
      ciphertextDigest:b.readback.digest,manifestDigest:b.readback.manifestHash,imageId:b.readback.runtime.identity.imageId,platform:b.readback.runtime.identity.platform});
  }catch(error){approvedSelectedReceipts.delete(receipt as object);throw reviewError(error);}
}

/** Exact source-only check while the separately proven owned safety stage
 * exists. The actual restore permit supplies the redeemed source identity;
 * no name, digest, caller callback or stage exception is accepted. */
export async function recheckApprovedSelectedSourceDuringSafety(root:string,lease:unknown,permit:unknown,stageProof:unknown):Promise<void>{
  const {assertApprovedRestoreOperationAuthority}=await import('./approved-restore-review.js');
  const {assertCanonicalBackupStage}=await import('./actual-backup-work.js');
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  const proof=authority.selectedContinuity,b=approvedSelectedContinuities.get(proof),source=authority.reservation.source;
  if(!b||b.root!==root||b.lease!==lease||b.ownerBootId!==authority.reservation.ownerBootId||
    b.archiveName!==source.source.label||b.readback.digest!==source.ciphertextDigest||b.readback.manifestHash!==source.manifestDigest)throw unavailable();
  const handles:FileHandle[]=[];
  try{
    await assertCanonicalBackupStage(root,lease,stageProof);
    if(!sameApprovedOwner(b.owner,await observeApprovedOwner(root,lease,b.ownerBootId)))throw unavailable();
    const parents=await openMaintenanceParents(root,lease,handles);
    const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
    const {archive,sidecar,key}=await openFixedArchivePair(parents,backups,b.archiveName,BigInt(Number.MAX_SAFE_INTEGER),handles);
    const files=[archive,sidecar,key] as const;
    const observe=async()=>observeFixedArchiveReadback(parents,backups,files,b.archiveName,await resolveApprovedRuntimeForHost(root),b.readback.manifestHash);
    if(!sameReadback(b.readback,await observe()))throw unavailable();
    const checked=await assertApprovedRestoreOperationAuthority(root,lease,permit);
    if(checked.selectedContinuity!==proof||checked.reservation!==authority.reservation)throw unavailable();
    await assertCanonicalBackupStage(root,lease,stageProof);
    if(!sameReadback(b.readback,await observe()))throw unavailable();
    const final=await assertApprovedRestoreOperationAuthority(root,lease,permit);
    if(final.selectedContinuity!==proof||final.reservation!==authority.reservation)throw unavailable();
    await assertCanonicalBackupStage(root,lease,stageProof);
    for(const file of files)await verifyPrivateFile(file);
    await verifyRotationScope(root,lease,parents,[backups]);
  }catch(error){approvedSelectedContinuities.delete(proof);throw reviewError(error);}
  finally{try{await closeRotationHandles(handles);}catch(error){approvedSelectedContinuities.delete(proof);throw reviewError(error);}}
}

/** Verify the exact selected and independently authenticated safety receipts
 * together under one actual restore permit. No fixture, stage bypass, path,
 * callback or caller-supplied readback can enter this authority boundary. */
export async function recheckApprovedRestoreSourceAndSafety(root:string,lease:unknown,permit:unknown,safetyReceipt:unknown):Promise<void>{
  const {assertApprovedRestoreOperationAuthority}=await import('./approved-restore-review.js');
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  const proof=authority.selectedContinuity,selected=approvedSelectedContinuities.get(proof);
  const safety=safetyReceipt&&typeof safetyReceipt==='object'?approvedSelectedReceipts.get(safetyReceipt):undefined;
  const source=authority.reservation.source,ownerBootId=authority.reservation.ownerBootId;
  if(!selected||!safety||selected.root!==root||safety.root!==root||selected.lease!==lease||safety.lease!==lease||
     selected.ownerBootId!==ownerBootId||safety.ownerBootId!==ownerBootId||performance.now()>=safety.expires||
     selected.archiveName!==source.source.label||selected.readback.digest!==source.ciphertextDigest||selected.readback.manifestHash!==source.manifestDigest||
     !sameApprovedOwner(selected.owner,safety.owner))throw unavailable();
  try{
    await verifyApprovedHeldArchivePair(root,lease,permit,authority,selected.owner,
      {name:selected.archiveName,expected:selected.readback},{name:safety.archiveName,expected:safety.readback});
    if(performance.now()>=safety.expires||approvedSelectedReceipts.get(safetyReceipt as object)!==safety||
       approvedSelectedContinuities.get(proof)!==selected)throw unavailable();
  }catch(error){approvedSelectedContinuities.delete(proof);approvedSelectedReceipts.delete(safetyReceipt as object);throw reviewError(error);}
}

const approvedStageAttempts=new WeakSet<object>();
/** Verify a private staged image only after the actual durable safety
 * publication and exact original restore permit. No plaintext retained,
 * no live-directory switch, no runtime start and no installer capability. */
export async function verifyApprovedRestoreStage(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown):Promise<void>{
  const {assertApprovedRestoreOperationAuthority}=await import('./approved-restore-review.js');
  const {assertPublishedRestoreSafety}=await import('./actual-backup.js');
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  const proof=authority.selectedContinuity,binding=approvedSelectedContinuities.get(proof),source=authority.reservation.source;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.ownerBootId!==authority.reservation.ownerBootId||
    binding.archiveName!==source.source.label||binding.readback.digest!==source.ciphertextDigest||
    binding.readback.manifestHash!==source.manifestDigest||approvedStageAttempts.has(proof))throw unavailable();
  approvedStageAttempts.add(proof);
  try{
    await assertPublishedRestoreSafety(root,lease,journal,safetyProof,permit);
    const verified=await authenticate(root,lease,{kind:'selected-readback',archiveName:binding.archiveName,ownerBootId:binding.ownerBootId},
      undefined,{kind:'approved',expected:binding.readback});
    await verifyCompletedWorkspacesAfterCleanup(root,lease,verified.readback);
    if(approvedSelectedContinuities.get(proof)!==binding||!sameReadback(binding.readback,verified.readback)||
      !sameApprovedOwner(binding.owner,await observeApprovedOwner(root,lease,binding.ownerBootId)))throw unavailable();
    // The safety verifier also holds both exact source pairs through final
    // file readback; it must be last, after scratch was positively retired.
    await assertPublishedRestoreSafety(root,lease,journal,safetyProof,permit);
  }catch(error){approvedSelectedContinuities.delete(proof);throw reviewError(error);}
}

declare const stagePairBrand:unique symbol;
export interface ApprovedRestoreStageArchivePair{readonly [stagePairBrand]:true}
interface StagePairBinding{
  readonly root:string;readonly lease:ActualRuntimeLockLease;readonly permit:unknown;readonly journal:unknown;readonly safetyProof:unknown;
  readonly selected:ApprovedSelectedBinding;readonly safety:ApprovedSelectedBinding;readonly receipt:ApprovedSelectedSourceReceipt;scope?:unknown;
}
const stagedArchivePairs=new WeakMap<object,StagePairBinding>();
/** Bind authenticated pair evidence to this durable operation and lease
 * before staging, not to the expired UI review clock. */
export async function prepareApprovedRestoreStageArchivePair(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown):Promise<ApprovedRestoreStageArchivePair>{
  const {assertApprovedRestoreOperationAuthority}=await import('./approved-restore-review.js');
  const {assertPublishedRestoreSafety}=await import('./actual-backup.js');
  const {assertApprovedRestoreInstallPlan,inspectApprovedRestoreJournal}=await import('./approved-restore-journal.js');
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  const selected=approvedSelectedContinuities.get(authority.selectedContinuity);
  if(!selected||selected.root!==root||selected.lease!==lease)throw unavailable();
  const plan=await assertApprovedRestoreInstallPlan(root,lease,journal,permit,safetyProof);
  if(plan.stage!==null)throw unavailable();
  await assertPublishedRestoreSafety(root,lease,journal,safetyProof,permit);
  const record=await inspectApprovedRestoreJournal(root,lease,journal),owner=authority.reservation.ownerBootId;
  if(record.phase!=='install-planned'||!record.safety)throw unavailable();
  const {receipt}=await prepareApprovedSelectedSourceReceipt(root,lease,owner,record.safety.name);
  const projection=await describeApprovedSelectedSourceReceipt(root,lease,owner,receipt);
  if(projection.source.label!==record.safety.name||projection.ciphertextDigest!==record.safety.digest||
    projection.manifestDigest!==record.safety.manifestHash||projection.sizeBytes!==record.safety.sizeBytes||
    projection.imageId!==record.imageId||projection.platform!==record.platform)throw unavailable();
  await recheckApprovedRestoreSourceAndSafety(root,lease,permit,receipt);
  const safety=approvedSelectedReceipts.get(receipt);
  if(!safety||approvedSelectedContinuities.get(authority.selectedContinuity)!==selected)throw unavailable();
  const proof=Object.freeze(Object.create(null)) as ApprovedRestoreStageArchivePair;
  stagedArchivePairs.set(proof,{root,lease,permit,journal,safetyProof,selected,safety,receipt});
  return proof;
}
/** Recheck both exact original ciphertexts/key with their descriptors held
 * while only this actual positively owned stage is exempted from the fence. */
export async function recheckApprovedRestoreStageArchivePair(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,
  proof:unknown,scope:unknown,observed?:Readback,physical?:PhysicalStageWitness):Promise<void>{
  const binding=proof&&typeof proof==='object'?stagedArchivePairs.get(proof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.permit!==permit||binding.journal!==journal||binding.safetyProof!==safetyProof)throw unavailable();
  const {assertApprovedRestoreOperationAuthority}=await import('./approved-restore-review.js');
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  try{
    if(approvedSelectedContinuities.get(authority.selectedContinuity)!==binding.selected||
      approvedSelectedReceipts.get(binding.receipt)!==binding.safety||
      (observed&&!sameReadback(observed,binding.selected.readback))||(binding.scope!==undefined&&binding.scope!==scope))throw unavailable();
    await verifyApprovedHeldArchivePair(root,lease,permit,authority,binding.selected.owner,
      {name:binding.selected.archiveName,expected:binding.selected.readback},{name:binding.safety.archiveName,expected:binding.safety.readback},
      {journal,safetyProof,proof:scope,physical});
    binding.scope=scope;
  }catch(error){
    stagedArchivePairs.delete(proof as object);approvedSelectedContinuities.delete(authority.selectedContinuity);
    approvedSelectedReceipts.delete(binding.receipt);throw reviewError(error);
  }
}

/** Same original pair and sealed stage scope under the genuine
 * preserved anchor. No re-issued receipt or caller path. */
export async function recheckApprovedRestoreMovementArchivePair(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,
  proof:unknown,scope:unknown,stageProof:unknown,preservationProof:unknown):Promise<RestoreMovementArchiveReadback>{
  const binding=proof&&typeof proof==='object'?stagedArchivePairs.get(proof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.permit!==permit||binding.journal!==journal||binding.safetyProof!==safetyProof||
    !scope||binding.scope!==scope)throw unavailable();
  const {assertApprovedRestoreOperationAuthority}=await import('./approved-restore-review.js');
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  try{
    if(approvedSelectedContinuities.get(authority.selectedContinuity)!==binding.selected||approvedSelectedReceipts.get(binding.receipt)!==binding.safety)throw unavailable();
    return await verifyApprovedHeldMovementArchivePair(root,lease,permit,authority,binding.selected.owner,
      {name:binding.selected.archiveName,expected:binding.selected.readback},{name:binding.safety.archiveName,expected:binding.safety.readback},
      {journal,safetyProof,scope,stageProof,preservationProof});
  }catch(error){
    stagedArchivePairs.delete(proof as object);approvedSelectedContinuities.delete(authority.selectedContinuity);
    approvedSelectedReceipts.delete(binding.receipt);throw reviewError(error);
  }
}
