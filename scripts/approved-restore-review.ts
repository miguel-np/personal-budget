import {observeRestoreProofStep as trace} from './restore-proof-diagnostics.mjs';
import type {ChildProcess} from 'node:child_process';
import type {RestoreApiPrebindScope,ApprovedRestoreApiPrebind} from './approved-restore-api-prebind.js';
import type {OwnedRestoredApiController} from './maintenance-owned-children.mjs';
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
import { assertRestoreInitialBudgetIntentCompatible } from '../services/api/src/first-budget-intent.js';
import { restoreArchiveAuthenticationTimeoutMs } from '../services/api/src/restore-review-deadlines.js';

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
  readonly reservation:BackupRestorationReservation;readonly selectedContinuity:ApprovedSelectedSourceContinuity;readonly pausedProof:OwnedApiPausedForRestoreProof;postbind?:PostbindBinding}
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
  const owner=await trace('review-ready-owner',()=>ownerEvidence(root,lease,ownerBootId));
  const marker=owner.record,config=await trace('review-ready-config',()=>readApprovedLocalConfig(root));
  await trace('review-ready-intent',()=>assertRestoreInitialBudgetIntentCompatible(config.appState));
  const runtime=await trace('review-ready-runtime',()=>assertApprovedRuntime(root,config.dataDirectory));
  if(runtime.identity.imageId!==marker.imageId||runtime.identity.platform!==marker.platform)throw unavailable();
  await trace('review-ready-container',()=>assertRuntimeContainer(root,runtime,config.dataDirectory,'running'));
  if(!await trace('review-ready-health',()=>inspectApprovedContainerHealth(root,runtime,config.dataDirectory)))throw unavailable();
  const clear=await trace('review-ready-history',()=>inspectRetiredMaintenanceClear(root,lease));
  if(clear.kind!=='clear'||clear.history.length+1>=128)throw unavailable();
  const filesystem=await trace('review-ready-filesystem',()=>readBackupCreationFilesystemUnderOwnerLease(root,lease,ownerBootId));
  if(!filesystem.available||filesystem.key!=='existing'||filesystem.keyExpectation.kind!=='existing')throw unavailable();
  if(!sameOwner(owner,await trace('review-ready-owner-readback',()=>ownerEvidence(root,lease,ownerBootId))))throw unavailable();
  return {owner,filesystem,runtimeFingerprint:digest([ownerBootId,apiBootId,marker.guard,marker.ports,runtime.identity]),
    maintenanceFingerprint:digest(clear.history)};
}
function matchesReady(review:BackupRestorationReservation,ready:Ready):boolean{
  return ready.runtimeFingerprint===review.runtimeFingerprint&&ready.maintenanceFingerprint===review.maintenanceFingerprint&&
    equal(ready.filesystem.directories,review.directories)&&equal(ready.filesystem.keyExpectation,review.keyExpectation);
}
async function reauthenticateAcceptedSource(root:string,lease:ActualRuntimeLockLease,ownerBootId:string,reservation:BackupRestorationReservation,original:Reviewed):Promise<ApprovedSelectedSourceContinuity>{
  const started=performance.now();
  if(started>=original.expires)throw unavailable();
  const deadline=started+restoreArchiveAuthenticationTimeoutMs;
  const continuity=await redeemApprovedSelectedSourceReceipt(root,lease,ownerBootId,original.receipt);
  if(performance.now()>=deadline)throw unavailable();
  const ready=await checkedReady(root,lease,ownerBootId,reservation.apiBootId);
  if(!sameOwner(original.owner,ready.owner)||!matchesReady(reservation,ready)||performance.now()>=deadline)throw unavailable();
  return continuity;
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
  function expireUnusedReview(){
    if(!accepted&&!preparing&&reviewed&&performance.now()>=reviewed.expires)reviewed=undefined;
  }
  async function listSelections(lease:ActualRuntimeLockLease){
    expireUnusedReview();
    if(accepted||reviewed||preparing)throw unavailable();
    const owner=await ownerEvidence(root,lease,ownerBootId);
    const apiBootId=assertOwnedApiRestoreReviewIdentity(api,ownerBootId);
    await assertRestoreInitialBudgetIntentCompatible((await readApprovedLocalConfig(root)).appState);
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
    expireUnusedReview();
    if(accepted||reviewed||preparing)throw unavailable();
    preparing=true;
    try{
    const owner=await trace('review-owner',()=>ownerEvidence(root,lease,ownerBootId));
    await trace('review-request-proof',()=>consumeOwnedApiRestoreReviewRequest(api,ownerBootId,review,requestProof));
    const selection=selections.get(review.archiveSelectionId);selections.clear();
    if(!selection||!sameOwner(owner,selection.owner)||performance.now()>=selection.expires)throw unavailable();
    const apiBootId=assertOwnedApiRestoreReviewIdentity(api,ownerBootId);
    if(selection.apiBootId!==apiBootId||!(await trace('review-inventory',()=>candidates(root))).some(entry=>equal(entry,selection.entry)))throw unavailable();
    const ready=await trace('review-ready-before',()=>checkedReady(root,lease,ownerBootId,apiBootId));
    const {receipt}=await trace('review-archive',()=>prepareApprovedSelectedSourceReceipt(root,lease,ownerBootId,selection.entry.label));
    const source=await trace('review-archive-describe',()=>describeApprovedSelectedSourceReceipt(root,lease,ownerBootId,receipt));
    const reservation=parseBackupRestorationReservation({kind:'restore-full',operationId:review.operationId,ownerBootId,apiBootId,
      contextKey:review.contextKey,expectedMovementContext:review.expectedMovementContext,runtimeFingerprint:ready.runtimeFingerprint,
      maintenanceFingerprint:ready.maintenanceFingerprint,keyExpectation:ready.filesystem.keyExpectation,directories:ready.filesystem.directories,
      source,safetyBackup:'required_verified_before_restore'});
    if(!sameOwner(owner,ready.owner)||!matchesReady(reservation,await trace('review-ready-after',()=>checkedReady(root,lease,ownerBootId,apiBootId)))||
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
    const owner=await trace('accept-current-owner',()=>ownerEvidence(root,lease,ownerBootId));
    if(!sameOwner(original.owner,owner)||assertOwnedApiRestoreReviewIdentity(api,ownerBootId)!==reservation.apiBootId)throw unavailable();
    await trace('accept-delivery',()=>consumeOwnedApiRestoreReservationDelivery(api,ownerBootId,reservation,review,deliveryProof));
    const ready=await trace('accept-ready',()=>checkedReady(root,lease,ownerBootId,reservation.apiBootId));
    if(!sameOwner(original.owner,ready.owner)||!matchesReady(reservation,ready))throw unavailable();
    const selectedContinuity=await trace('accept-reauthenticate',()=>reauthenticateAcceptedSource(root,lease,ownerBootId,reservation,original));
    const pausedProof=await trace('accept-pause',()=>pauseOwnedApiForRestore(root,lease,api,frontend,pauseReview(reservation)));
    await trace('accept-pause-readback',()=>assertOwnedApiPausedForRestore(root,lease,pausedProof,pauseReview(reservation)));
    const after=await trace('accept-after-ready',()=>checkedReady(root,lease,ownerBootId,reservation.apiBootId));
    if(!sameOwner(original.owner,after.owner)||!matchesReady(reservation,after))throw unavailable();
    await trace('accept-source-continuity',()=>recheckApprovedSelectedSourceBytes(root,lease,ownerBootId,selectedContinuity));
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
  if(!binding||binding.root!==root||binding.lease!==lease||binding.postbind?.active)throw unavailable();
  const {reservation,selectedContinuity,pausedProof}=binding;
  try{
    if(!sameOwner(binding.owner,await ownerEvidence(root,binding.lease,reservation.ownerBootId)))throw unavailable();
    await assertOwnedApiPausedForRestore(root,binding.lease,pausedProof,pauseReview(reservation));
    if(binding.postbind?.active)throw unavailable();
    return Object.freeze({reservation,selectedContinuity,pausedProof});
  }catch(error){if(!binding.postbind?.active)operations.delete(permit as object);throw error;}
}

declare const postbindBrand:unique symbol;
export interface ApprovedRestoreOperationPostbind {readonly [postbindBrand]:true}
interface PostbindBinding {readonly scope:RestoreApiPrebindScope;readonly prebind:ApprovedRestoreApiPrebind;readonly handoff:ApprovedRestoreOperationPostbind;
  active:boolean;busy:boolean;failed:boolean;controller?:OwnedRestoredApiController}
function postbindOperation(scope:RestoreApiPrebindScope):OperationBinding{
  if(!Array.isArray(scope)||scope.length!==15)throw unavailable();
  const [root,lease,permit]=scope,binding=permit&&typeof permit==='object'?operations.get(permit):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease)throw unavailable();return binding;
}
function postbindScope(scope:RestoreApiPrebindScope,prebind:unknown,handoff?:unknown){
  const operation=postbindOperation(scope),postbind=operation.postbind;
  if(!postbind||postbind.prebind!==prebind||postbind.failed||postbind.busy||!postbind.scope.every((value,index)=>value===scope[index])||
    (handoff!==undefined&&postbind.handoff!==handoff))throw unavailable();
  return {operation,postbind};
}
async function recheckPostbindOwner(operation:OperationBinding):Promise<void>{
  if(operations.get(operation.postbind!.scope[2] as object)!==operation||
    !sameOwner(operation.owner,await ownerEvidence(operation.root,operation.lease,operation.reservation.ownerBootId)))throw unavailable();
}
/** One exact original permitted operation can enter the new boot handoff.
 * Nothing is writable or started here; old gate refusal is still required. */
export async function prepareApprovedRestoreOperationPostbind(input:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind):Promise<ApprovedRestoreOperationPostbind>{
  const scope=Object.freeze([...input]) as RestoreApiPrebindScope,operation=postbindOperation(scope);
  if(operation.postbind)throw unavailable();
  const {assertApprovedRestoreApiPrebind}=await import('./approved-restore-api-prebind.js');
  const view=await assertApprovedRestoreApiPrebind(...scope,prebind),r=operation.reservation;
  const old=await assertApprovedRestoreOperationAuthority(scope[0],scope[1],scope[2]);
  if(operation.postbind||postbindOperation(scope)!==operation||old.pausedProof!==operation.pausedProof||
    view.ownerBootId!==r.ownerBootId||view.operationId!==r.operationId||view.previousApiBootId!==r.apiBootId||
    view.previousContextKey!==r.contextKey||view.previousMovementContext!==r.expectedMovementContext)throw unavailable();
  const handoff=Object.freeze(Object.create(null)) as ApprovedRestoreOperationPostbind;
  operation.postbind={scope:Object.freeze([...scope]) as RestoreApiPrebindScope,prebind,handoff,active:false,busy:false,failed:false};
  return handoff;
}
/** The fixed launcher calls this only after consuming the actual inherited
 * grant, immediately before any listener bind. From this point old port-
 * refusal authority must not be used, even after a failed startup. */
export async function activateApprovedRestoreOperationPostbind(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,handoff:ApprovedRestoreOperationPostbind,child:ChildProcess):Promise<void>{
  if(!handoff||typeof handoff!=='object')throw unavailable();
  const {operation,postbind}=postbindScope(scope,prebind,handoff);
  if(postbind.active)throw unavailable();postbind.busy=true;
  try{
    const {assertApprovedRestoreApiPrebindConsumed}=await import('./approved-restore-api-prebind.js');
    assertApprovedRestoreApiPrebindConsumed(scope,prebind,child);
    await recheckPostbindOwner(operation);
    await assertOwnedApiPausedForRestore(operation.root,operation.lease,operation.pausedProof,pauseReview(operation.reservation));
    await recheckPostbindOwner(operation);assertApprovedRestoreApiPrebindConsumed(scope,prebind,child);postbind.active=true;
  }catch(error){postbind.failed=true;throw error;}
  finally{postbind.busy=false;}
}
/** Bind only the exact newly fenced child. No structurally matching ready
 * receipt can upgrade the previous restore permit or admit the frontend. */
export async function completeApprovedRestoreOperationPostbind(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,handoff:ApprovedRestoreOperationPostbind,controller:OwnedRestoredApiController):Promise<void>{
  if(!handoff||typeof handoff!=='object')throw unavailable();
  const {operation,postbind}=postbindScope(scope,prebind,handoff);
  if(!postbind.active||postbind.controller)throw unavailable();postbind.busy=true;
  try{
    const {assertApprovedRestoredApiFenced}=await import('./maintenance-owned-children.mjs');
    await recheckPostbindOwner(operation);await assertApprovedRestoredApiFenced(postbind.scope,prebind,controller);
    await recheckPostbindOwner(operation);postbind.controller=controller;
  }catch(error){postbind.failed=true;throw error;}
  finally{postbind.busy=false;}
}
/** Distinct read-only authority after private/direct bind. Old pause tokens
 * remain historical and cannot authorize new physical/engine mutations. */
export async function assertApprovedRestoreOperationAfterBind(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown){
  const {operation,postbind}=postbindScope(scope,prebind);
  if(!postbind.active||!postbind.controller||postbind.controller!==controller)throw unavailable();postbind.busy=true;
  try{
    const {assertApprovedRestoredApiFenced}=await import('./maintenance-owned-children.mjs');
    await recheckPostbindOwner(operation);
    const readiness=await assertApprovedRestoredApiFenced(postbind.scope,prebind,controller);
    await recheckPostbindOwner(operation);
    return Object.freeze({reservation:operation.reservation,selectedContinuity:operation.selectedContinuity,pausedProof:operation.pausedProof,freshApiBootId:postbind.controller.bootId,readiness});
  }catch(error){postbind.failed=true;throw error;}
  finally{postbind.busy=false;}
}
