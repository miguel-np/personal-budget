import { createHash, randomUUID } from 'node:crypto';
import { assertApprovedRuntimeOwnerLease, type ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import { assertApprovedRuntime, assertRuntimeContainer, inspectApprovedContainerHealth, readApprovedLocalConfig } from './actual-runtime-preflight.js';
import { inspectRetiredMaintenanceClear } from './maintenance-journal-history.js';
import { prepareApprovedSelectedSourceReceipt, describeApprovedSelectedSourceReceipt, redeemApprovedSelectedSourceReceipt,
  recheckApprovedSelectedSourceBytes, type ApprovedSelectedSourceReceipt, type ApprovedSelectedSourceContinuity } from './full-restore-preflight.js';
import { assertOwnedApiRestoreReviewIdentity, consumeOwnedApiRestoreReviewRequest, consumeOwnedApiRestoreReservationDelivery,
  pauseOwnedApiForRestore, assertOwnedApiPausedForRestore, type OwnedApiController, type OwnedFrontendController,
  type OwnedApiPausedForRestoreProof, type RestorePauseReview } from './maintenance-owned-children.mjs';
import type { RestoreIpcReview } from './maintenance-restore-ipc.js';
import { readBackupInventory, type BackupInventoryEntry } from '../services/api/src/backup-inventory.js';
import { readBackupCreationFilesystemUnderOwnerLease, type BackupCreationFilesystem } from '../services/api/src/backup-creation-filesystem.js';
import { parseBackupRestorationReservation, type BackupRestorationReservation } from '../services/api/src/backup-restoration.js';

const unavailable=()=>Error('Unconfirmed approved restore review. Preserve existing archives and data.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const digest=(a:unknown)=>createHash('sha256').update(JSON.stringify(a)).digest('hex');
const selectionTtl=300_000,reviewTtl=120_000,maxSelections=100;
type OwnerRecord=Awaited<ReturnType<typeof assertApprovedRuntimeOwnerLease>>;
interface OwnerEvidence {readonly record:OwnerRecord;readonly identity:string}
interface Selection {readonly entry:BackupInventoryEntry;readonly owner:OwnerEvidence;readonly apiBootId:string;readonly expires:number}
interface Reviewed {readonly lease:ActualRuntimeLockLease;readonly owner:OwnerEvidence;readonly review:RestoreIpcReview;
  readonly receipt:ApprovedSelectedSourceReceipt;readonly reservation:BackupRestorationReservation;readonly expires:number}
interface Ready {readonly owner:OwnerEvidence;readonly runtimeFingerprint:string;readonly maintenanceFingerprint:string;
  readonly filesystem:Extract<BackupCreationFilesystem,{available:true}>}
declare const operationBrand:unique symbol;
export interface ApprovedRestoreOperationAuthority {readonly [operationBrand]:true}
interface OperationBinding {readonly root:string;readonly lease:ActualRuntimeLockLease;readonly owner:OwnerEvidence;
  readonly reservation:BackupRestorationReservation;readonly selectedContinuity:ApprovedSelectedSourceContinuity;readonly pausedProof:OwnedApiPausedForRestoreProof}
const operations=new WeakMap<object,OperationBinding>();

async function ownerEvidence(root:string,lease:ActualRuntimeLockLease,ownerBootId:string):Promise<OwnerEvidence>{
  const record=await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId);
  return{record,identity:JSON.stringify(record)};
}
function sameOwner(a:OwnerEvidence,b:OwnerEvidence){return a.record===b.record&&a.identity===b.identity;}
function eligible(entry:BackupInventoryEntry):boolean{
  return entry.checksum==='present'&&entry.verification==='not_verified';
}
async function candidates(root:string):Promise<readonly BackupInventoryEntry[]>{
  const inventory=await readBackupInventory(root);
  if(inventory.availability!=='available'||!inventory.complete||inventory.totalRecognized!==inventory.entries.length||
    inventory.otherCandidateCount!==0||inventory.key!=='present_structurally'||inventory.entries.length>maxSelections)throw unavailable();
  return inventory.entries.filter(eligible);
}
async function checkedReady(root:string,lease:ActualRuntimeLockLease,ownerBootId:string,apiBootId:string):Promise<Ready>{
  const owner=await ownerEvidence(root,lease,ownerBootId);
  const marker=owner.record,config=await readApprovedLocalConfig(root);
  const runtime=await assertApprovedRuntime(root,config.dataDirectory);
  if(runtime.identity.imageId!==marker.imageId||runtime.identity.platform!==marker.platform)throw unavailable();
  await assertRuntimeContainer(root,runtime,config.dataDirectory,'running');
  if(!await inspectApprovedContainerHealth(root,runtime,config.dataDirectory))throw unavailable();
  const clear=await inspectRetiredMaintenanceClear(root,lease);
  if(clear.kind!=='clear'||clear.history.length+1>=128)throw unavailable();
  const filesystem=await readBackupCreationFilesystemUnderOwnerLease(root,lease,ownerBootId);
  if(!filesystem.available||filesystem.key!=='existing'||filesystem.keyExpectation.kind!=='existing')throw unavailable();
  if(!sameOwner(owner,await ownerEvidence(root,lease,ownerBootId)))throw unavailable();
  return {owner,filesystem,runtimeFingerprint:digest([ownerBootId,apiBootId,marker.guard,marker.ports,runtime.identity]),
    maintenanceFingerprint:digest(clear.history)};
}
function matchesReady(review:BackupRestorationReservation,ready:Ready):boolean{
  return ready.runtimeFingerprint===review.runtimeFingerprint&&ready.maintenanceFingerprint===review.maintenanceFingerprint&&
    equal(ready.filesystem.directories,review.directories)&&equal(ready.filesystem.keyExpectation,review.keyExpectation);
}
function pauseReview(reservation:BackupRestorationReservation):RestorePauseReview{
  return {ownerBootId:reservation.ownerBootId,apiBootId:reservation.apiBootId,operationId:reservation.operationId,
    contextKey:reservation.contextKey,expectedMovementContext:reservation.expectedMovementContext};
}

/** Parent-held ledger for the future actual restore-only IPC attachment.
 * All accepted messages must carry exact opaque proof from the private owned
 * API child. The current launcher never attaches this ledger and its actual
 * user-confirmed restore route remains disabled. No generic authority or
 * arbitrary source path/callback is accepted, and no data install or restart. */
export function createApprovedRestoreReviewLedger(root:string,ownerBootId:string,api:OwnedApiController,frontend:OwnedFrontendController){
  const selections=new Map<string,Selection>();
  let reviewed:Reviewed|undefined,accepted=false,preparing=false;
  async function listSelections(lease:ActualRuntimeLockLease){
    if(accepted||reviewed||preparing)throw unavailable();
    const owner=await ownerEvidence(root,lease,ownerBootId);
    const apiBootId=assertOwnedApiRestoreReviewIdentity(api,ownerBootId);
    const entries=await candidates(root);
    if(accepted||reviewed||preparing||!sameOwner(owner,await ownerEvidence(root,lease,ownerBootId))||
      apiBootId!==assertOwnedApiRestoreReviewIdentity(api,ownerBootId))throw unavailable();
    selections.clear();
    return entries.map(entry=>{
      const archiveSelectionId=randomUUID();
      selections.set(archiveSelectionId,{entry,owner,apiBootId,expires:performance.now()+selectionTtl});
      return Object.freeze({label:entry.label,archiveSelectionId});
    });
  }
  async function prepareReview(lease:ActualRuntimeLockLease,review:RestoreIpcReview,requestProof:unknown):Promise<BackupRestorationReservation>{
    if(accepted||reviewed||preparing)throw unavailable();
    preparing=true;
    try{
    const owner=await ownerEvidence(root,lease,ownerBootId);
    await consumeOwnedApiRestoreReviewRequest(api,ownerBootId,review,requestProof);
    const selection=selections.get(review.archiveSelectionId);selections.clear();
    if(!selection||!sameOwner(owner,selection.owner)||performance.now()>=selection.expires)throw unavailable();
    const apiBootId=assertOwnedApiRestoreReviewIdentity(api,ownerBootId);
    if(selection.apiBootId!==apiBootId||!(await candidates(root)).some(entry=>equal(entry,selection.entry)))throw unavailable();
    const ready=await checkedReady(root,lease,ownerBootId,apiBootId);
    const {receipt}=await prepareApprovedSelectedSourceReceipt(root,lease,ownerBootId,selection.entry.label);
    const source=await describeApprovedSelectedSourceReceipt(root,lease,ownerBootId,receipt);
    const reservation=parseBackupRestorationReservation({kind:'restore-full',operationId:review.operationId,ownerBootId,apiBootId,
      contextKey:review.contextKey,expectedMovementContext:review.expectedMovementContext,runtimeFingerprint:ready.runtimeFingerprint,
      maintenanceFingerprint:ready.maintenanceFingerprint,keyExpectation:ready.filesystem.keyExpectation,directories:ready.filesystem.directories,
      source,safetyBackup:'required_verified_before_restore'});
    if(!sameOwner(owner,ready.owner)||!matchesReady(reservation,await checkedReady(root,lease,ownerBootId,apiBootId))||
      apiBootId!==assertOwnedApiRestoreReviewIdentity(api,ownerBootId)||performance.now()>=selection.expires||accepted)throw unavailable();
    reviewed={lease,owner,review,receipt,reservation,expires:performance.now()+reviewTtl};
    return reservation;
    }finally{preparing=false;}
  }
  /** Future actual parent after-response delivery only. The owned child route
   * must have performed its explicit one-use consent and current-context
   * checks before emitting this exact reservation. No current attach site. */
  async function acceptUnderFreshLease(lease:ActualRuntimeLockLease,reservation:BackupRestorationReservation,review:RestoreIpcReview,deliveryProof:unknown):Promise<ApprovedRestoreOperationAuthority>{
    if(accepted)throw unavailable();
    const original=reviewed;reviewed=undefined;accepted=true;
    if(preparing)throw unavailable();
    if(!original||original.lease===lease||original.review!==review||!equal(original.reservation,reservation)||performance.now()>=original.expires)throw unavailable();
    const owner=await ownerEvidence(root,lease,ownerBootId);
    if(!sameOwner(original.owner,owner)||assertOwnedApiRestoreReviewIdentity(api,ownerBootId)!==reservation.apiBootId)throw unavailable();
    await consumeOwnedApiRestoreReservationDelivery(api,ownerBootId,reservation,review,deliveryProof);
    const ready=await checkedReady(root,lease,ownerBootId,reservation.apiBootId);
    if(!sameOwner(original.owner,ready.owner)||!matchesReady(reservation,ready))throw unavailable();
    const selectedContinuity=await redeemApprovedSelectedSourceReceipt(root,lease,ownerBootId,original.receipt);
    if(performance.now()>=original.expires)throw unavailable();
    const pausedProof=await pauseOwnedApiForRestore(root,lease,api,frontend,pauseReview(reservation));
    await assertOwnedApiPausedForRestore(root,lease,pausedProof,pauseReview(reservation));
    const after=await checkedReady(root,lease,ownerBootId,reservation.apiBootId);
    if(!sameOwner(original.owner,after.owner)||!matchesReady(reservation,after))throw unavailable();
    await recheckApprovedSelectedSourceBytes(root,lease,ownerBootId,selectedContinuity);
    const permit=Object.freeze(Object.create(null)) as ApprovedRestoreOperationAuthority;
    operations.set(permit,{root,lease,owner:original.owner,reservation:original.reservation,selectedContinuity,pausedProof});
    return permit;
  }
  return Object.freeze({listSelections,prepareReview,acceptUnderFreshLease});
}

/** Same-operation read-only authority check for future distinct restore
 * journal/safety engine. Whole-inventory source fences must be separately
 * checked at the appropriate publication boundaries; no stage bypass here. */
export async function assertApprovedRestoreOperationAuthority(root:string,lease:unknown,permit:unknown):Promise<{
 readonly reservation:BackupRestorationReservation;readonly selectedContinuity:ApprovedSelectedSourceContinuity;readonly pausedProof:OwnedApiPausedForRestoreProof
}>{
  const binding=permit&&typeof permit==='object'?operations.get(permit):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease)throw unavailable();
  const {reservation,selectedContinuity,pausedProof}=binding;
  try{
    if(!sameOwner(binding.owner,await ownerEvidence(root,binding.lease,reservation.ownerBootId)))throw unavailable();
    await assertOwnedApiPausedForRestore(root,binding.lease,pausedProof,pauseReview(reservation));
    return Object.freeze({reservation,selectedContinuity,pausedProof});
  }catch(error){operations.delete(permit as object);throw error;}
}
