import type {PostbindCacheTopology} from './restore-cache-enrollment-topology.js';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { readBackupInventory } from '../services/api/src/backup-inventory.js';
import { assertApprovedRuntimeOwnerLease,type ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import { assertCompletedWorkspacesClear } from './canonical-archive-workspace.js';
import { openHeldArchivePair,verifyHeldArchivePair,verifyHeldArchivePairFiles,type Readback } from './canonical-archive-source.js';
import { resolveApprovedRuntimeForHost,type ValidatedActualRuntime } from './actual-runtime-preflight.js';
import { closeRotationHandles,fdPath,openMaintenanceParents,privateDirectory,sameIdentity,verifyPrivateFile,verifyRotationScope,type PrivateFile,type PrivateDirectory } from './maintenance-rotation-files.js';
import type { ApprovedRestoreMovementScope } from './approved-restore-stage-scope.js';
import type { RestoreSwitchProgress } from './approved-restore-journal-record.js';
import { verifyHeldMoveTopologyAndPairFiles,verifyHeldMoveResultTopologyAndPairFiles,type RestoreMoveReadback } from './restore-root-move-readback.js';
import { directoryIdentity,type RestorePhysicalTree } from './restore-physical-roots.js';
import type {RestoreMoveIntentEvidence} from './approved-restore-journal-record.js';
import type {RestoreMoveObservation} from './restore-root-move-observation.js';
import type { PhysicalStageWitness } from './physical-restore-stage.js';
import type { assertApprovedRestoreOperationAuthority } from './approved-restore-review.js';

type Authority=Awaited<ReturnType<typeof assertApprovedRestoreOperationAuthority>>;
type Owner=Awaited<ReturnType<typeof assertApprovedRuntimeOwnerLease>>;
type OwnerEvidence={readonly record:Owner;readonly identity:string};
interface NamedReadback {readonly name:string;readonly expected:Readback}
interface StageScope{readonly journal:unknown;readonly safetyProof:unknown;readonly proof:unknown;readonly physical?:PhysicalStageWitness|undefined}
const unavailable=()=>Error('Unconfirmed restore archive pair. Preserve the journal and all copies.');

async function assertPairAuthority(root:string,lease:unknown,permit:unknown,authority:Authority,owner:OwnerEvidence):Promise<void>{
  const {assertApprovedRestoreOperationAuthority}=await import('./approved-restore-review.js');
  const current=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  const observed=await assertApprovedRuntimeOwnerLease(root,lease,authority.reservation.ownerBootId);
  if(current.selectedContinuity!==authority.selectedContinuity||current.reservation!==authority.reservation||current.pausedProof!==authority.pausedProof||
     observed!==owner.record||JSON.stringify(observed)!==owner.identity)throw unavailable();
}

/** File readback only, never a restore capability. The caller must supply
 * privately resolved receipt evidence; the real opaque operation permit is
 * rechecked with both descriptor sets held before final file observations. */
export async function verifyApprovedHeldArchivePair(root:string,lease:unknown,permit:unknown,authority:Authority,
  owner:OwnerEvidence,selected:NamedReadback,safety:NamedReadback,stage?:StageScope):Promise<void>{
  const checkAuthority=()=>assertPairAuthority(root,lease,permit,authority,owner);
  const handles:FileHandle[]=[];
  try{
    await checkAuthority();
    const parents=await openMaintenanceParents(root,lease,handles);
    const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
    let scratch:PrivateDirectory|undefined;
    async function checkWorkspace(){
      if(stage){
        const {assertApprovedRestoreStageScope}=await import('./approved-restore-stage-scope.js');
        scratch=await assertApprovedRestoreStageScope(root,lease,permit,stage.journal,stage.safetyProof,stage.proof,handles);
      }
      await assertCompletedWorkspacesClear(parents,backups,scratch);
    }
    await checkWorkspace();
    const pair=await openHeldArchivePair(parents,backups,selected,safety,handles);
    await verifyHeldArchivePair(parents,backups,pair,await resolveApprovedRuntimeForHost(root));
    await checkAuthority();
    await checkWorkspace();
    await verifyHeldArchivePair(parents,backups,pair,await resolveApprovedRuntimeForHost(root));
    await verifyRotationScope(root,lease,parents,scratch?[backups,scratch]:[backups]);
    if(stage?.physical){
      if(!scratch)throw unavailable();
      const {verifyPhysicalStageAndHeldPairFiles}=await import('./physical-restore-stage.js');
      await verifyPhysicalStageAndHeldPairFiles(root,lease,authority.reservation.operationId,scratch,stage.physical,pair);
    }else await verifyHeldArchivePairFiles(pair);
  }finally{await closeRotationHandles(handles);}
}

export async function assertApprovedInventoryMember(root: string, lease: unknown, ownerBootId: string, archiveName: string, archive: PrivateFile, runtime: ValidatedActualRuntime): Promise<void> {
  const owner = await assertApprovedRuntimeOwnerLease(root, lease, ownerBootId);
  if (owner.imageId !== runtime.identity.imageId || owner.platform !== runtime.identity.platform) throw unavailable();
  // Only entries from the fixed metadata inventory are eligible. The actual
  // opened private file (not user-provided metadata) must match that observation.
  const inventory = await readBackupInventory(root);
  const entry = inventory.entries.find(item => item.label === archiveName);
  if (inventory.availability !== 'available' || !inventory.complete || inventory.key !== 'present_structurally' ||
      !entry || entry.checksum !== 'present' || entry.sizeBytes !== Number(archive.info.size) ||
      entry.modifiedAt !== new Date(Number(archive.info.mtimeMs)).toISOString()) throw unavailable();
  await verifyPrivateFile(archive);
}

export interface MovementArchiveScopeRequest{
  readonly journal:unknown;readonly safetyProof:unknown;readonly scope:unknown;readonly stageProof:unknown;readonly preservationProof:unknown;
}
export type RestoreMovementArchiveReadback=
  {readonly phase:'install-switching';readonly progress:null;readonly state:'preservation_open_unrecorded';readonly next:null}|
  ({readonly phase:'preservation-open'|'install-moving'|'install-verified';readonly progress:RestoreSwitchProgress}&RestoreMoveReadback);
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function sameMovementScope(before:ApprovedRestoreMovementScope,after:ApprovedRestoreMovementScope):boolean{
  return before.operationId===after.operationId&&before.phase===after.phase&&before.progressRecorded===after.progressRecorded&&
    equal(before.install,after.install)&&equal(before.progress,after.progress)&&equal(before.topology,after.topology)&&
    sameIdentity(before.stage.info,after.stage.info)&&sameIdentity(before.preserved.info,after.preserved.info);
}
function movementReadback(scope:ApprovedRestoreMovementScope,topology:RestoreMoveReadback):RestoreMovementArchiveReadback{
  if(!equal(scope.topology,topology))throw unavailable();
  if(scope.phase==='install-switching'){
    if(scope.progressRecorded||topology.state!=='exact_recorded')throw unavailable();
    return Object.freeze({phase:scope.phase,progress:null,state:'preservation_open_unrecorded',next:null});
  }
  if(!scope.progressRecorded)throw unavailable();
  return Object.freeze({phase:scope.phase,progress:scope.progress,...topology});
}
export interface RestoreMovementResultArchiveReadback{readonly readback:RestoreMovementArchiveReadback;readonly destination:RestorePhysicalTree}
type MovementMode={readonly kind:'topology'}|{readonly kind:'result';readonly moveProof:unknown};
function assertPendingResultScope(scope:ApprovedRestoreMovementScope,intent:RestoreMoveIntentEvidence):void{
  const last=scope.progress.moves.at(-1);
  if(scope.phase!=='install-moving'||!scope.progressRecorded||scope.topology.state!=='pending_after_unverified'||
    !last||last.result!==null||last.action!==intent.action||last.root!==intent.root||!equal(last.source,intent.source)||
    !equal(scope.progress.hardenedRootIdentity,intent.hardenedRootIdentity)||!equal(scope.progress.preservedRootIdentity,intent.preservedRootIdentity))throw unavailable();
}
/** Separate post-preservation path. Both original archive descriptor sets
 * and the exact operation-owned stage/preserved anchors remain held until
 * the final fixed journal topology and subsequent archive metadata checks
 * finish. No generic workspace waiver or physical move authority. */
async function verifyMovementPair(root:string,lease:ActualRuntimeLockLease,permit:unknown,authority:Authority,owner:OwnerEvidence,
  selected:NamedReadback,safety:NamedReadback,movement:MovementArchiveScopeRequest,mode:MovementMode):Promise<{readback:RestoreMovementArchiveReadback;destination?:RestorePhysicalTree}>{
  const {assertApprovedRestoreStageScopeForMovement}=await import('./approved-restore-stage-scope.js');
  const handles:FileHandle[]=[];
  try{
    const checkAuthority=()=>assertPairAuthority(root,lease,permit,authority,owner);
    const checkScope=()=>assertApprovedRestoreStageScopeForMovement(root,lease,permit,movement.journal,movement.safetyProof,movement.scope,
      movement.stageProof,movement.preservationProof,handles);
    await checkAuthority();
    const before=await checkScope(),parents=await openMaintenanceParents(root,lease,handles);
    if(before.operationId!==authority.reservation.operationId||!equal(directoryIdentity(parents.hardened.info),before.progress.hardenedRootIdentity))throw unavailable();
    const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
    const pair=await openHeldArchivePair(parents,backups,selected,safety,handles);
    await verifyHeldArchivePair(parents,backups,pair,await resolveApprovedRuntimeForHost(root));
    await checkAuthority();
    const checked=await checkScope();
    if(!sameMovementScope(before,checked))throw unavailable();
    let observation:RestoreMoveObservation|undefined;
    if(mode.kind==='result'){
      const {assertApprovedRestorePendingMove}=await import('./approved-restore-root-move.js');
      const pending=await assertApprovedRestorePendingMove(root,lease,permit,movement.journal,movement.safetyProof,movement.stageProof,movement.preservationProof,mode.moveProof);
      assertPendingResultScope(checked,pending.intent);observation=pending.observation;
    }
    await verifyHeldArchivePair(parents,backups,pair,await resolveApprovedRuntimeForHost(root));
    await verifyRotationScope(root,lease,parents,[backups,before.stage,before.preserved,checked.stage,checked.preserved]);
    if(observation){const result=await verifyHeldMoveResultTopologyAndPairFiles(root,lease,checked.operationId,checked.install,checked.progress,pair,observation);
      return {readback:movementReadback(checked,result.topology),destination:result.destination};}
    const topology=await verifyHeldMoveTopologyAndPairFiles(root,lease,checked.operationId,checked.install,checked.progress,pair);
    return {readback:movementReadback(checked,topology)};
  }finally{await closeRotationHandles(handles);}
}

export async function verifyApprovedHeldMovementArchivePair(root:string,lease:ActualRuntimeLockLease,permit:unknown,authority:Authority,owner:OwnerEvidence,
  selected:NamedReadback,safety:NamedReadback,movement:MovementArchiveScopeRequest):Promise<RestoreMovementArchiveReadback>{
  return (await verifyMovementPair(root,lease,permit,authority,owner,selected,safety,movement,{kind:'topology'})).readback;
}
/** Actual result-specific pair recheck with the genuine consumed move's own
 * original observation, never a caller-provided destination witness. */
export async function verifyApprovedHeldMovementResultArchivePair(root:string,lease:ActualRuntimeLockLease,permit:unknown,authority:Authority,owner:OwnerEvidence,
  selected:NamedReadback,safety:NamedReadback,movement:MovementArchiveScopeRequest,moveProof:unknown):Promise<RestoreMovementResultArchiveReadback>{
  const value=await verifyMovementPair(root,lease,permit,authority,owner,selected,safety,movement,{kind:'result',moveProof});
  if(!value.destination||value.readback.phase!=='install-moving'||value.readback.state!=='pending_after_unverified')throw unavailable();
  return {readback:value.readback,destination:value.destination};
}

async function assertPostbindPairAuthority(root:string,lease:unknown,authority:Authority,owner:OwnerEvidence,postbind:PostbindCacheTopology):Promise<void>{
  const {assertApprovedRestoreOperationAfterBind}=await import('./approved-restore-review.js');
  const current=await assertApprovedRestoreOperationAfterBind(postbind.scope,postbind.prebind,postbind.controller);
  const observed=await assertApprovedRuntimeOwnerLease(root,lease,authority.reservation.ownerBootId);
  if(current.selectedContinuity!==authority.selectedContinuity||current.reservation!==authority.reservation||current.pausedProof!==authority.pausedProof||
    observed!==owner.record||JSON.stringify(observed)!==owner.identity||current.readiness.inventoryDigest!==postbind.baseline.view.inventoryDigest||current.readiness.cacheLocalId!==postbind.cacheLocalId)throw unavailable();
}

/** Actual enrollment-only pair after the exact installed aggregate. Original
 * held source/safety/key descriptors survive final cache topology checks. */
export async function verifyApprovedHeldCacheArchivePair(root:string,lease:ActualRuntimeLockLease,permit:unknown,authority:Authority,owner:OwnerEvidence,
  selected:NamedReadback,safety:NamedReadback,movement:MovementArchiveScopeRequest,completionProof:unknown,continuationProof:unknown):Promise<void>{
  const {assertApprovedRestoreStageScopeForCache}=await import('./approved-restore-stage-scope.js');
  const {verifyHeldCacheTopologyAndPairFiles}=await import('./restore-cache-enrollment-topology.js');
  const handles:FileHandle[]=[];
  try{
    const {readApprovedRestoreCacheContinuationScope}=await import('./approved-restore-cache-continuation.js');
    const request=readApprovedRestoreCacheContinuationScope(root,lease,permit,movement.journal,movement.safetyProof,movement.stageProof,movement.preservationProof,completionProof,continuationProof);
    const checkAuthority=()=>request.postbind?assertPostbindPairAuthority(root,lease,authority,owner,request.postbind):assertPairAuthority(root,lease,permit,authority,owner);
    if(request.postbind?.history?.activeRetired){
      await checkAuthority();const {assertApprovedRestoreRetiredStageScope}=await import('./approved-restore-stage-scope.js');
      const checkRetired=()=>assertApprovedRestoreRetiredStageScope(root,lease,permit,movement.journal,movement.safetyProof,movement.scope,request);
      await checkRetired();const parents=await openMaintenanceParents(root,lease,handles),backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
      const pair=await openHeldArchivePair(parents,backups,selected,safety,handles);await verifyHeldArchivePair(parents,backups,pair,await resolveApprovedRuntimeForHost(root));
      await checkAuthority();await checkRetired();await verifyHeldArchivePair(parents,backups,pair,await resolveApprovedRuntimeForHost(root));await verifyRotationScope(root,lease,parents,[backups]);
      await checkRetired();await verifyHeldArchivePairFiles(pair);return;
    }
    const check=()=>assertApprovedRestoreStageScopeForCache(root,lease,permit,movement.journal,movement.safetyProof,movement.scope,movement.stageProof,movement.preservationProof,completionProof,continuationProof,handles);
    await checkAuthority();
    const first=await check(),parents=await openMaintenanceParents(root,lease,handles);
    if(first.operationId!==authority.reservation.operationId||!equal(directoryIdentity(parents.hardened.info),first.progress.hardenedRootIdentity))throw unavailable();
    const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
    const pair=await openHeldArchivePair(parents,backups,selected,safety,handles);
    await verifyHeldArchivePair(parents,backups,pair,await resolveApprovedRuntimeForHost(root));
    await checkAuthority();
    const checked=await check();if(first.request!==checked.request||!sameIdentity(first.stage.info,checked.stage.info)||!sameIdentity(first.preserved.info,checked.preserved.info))throw unavailable();
    await verifyHeldArchivePair(parents,backups,pair,await resolveApprovedRuntimeForHost(root));
    await verifyRotationScope(root,lease,parents,[backups,first.stage,first.preserved,checked.stage,checked.preserved]);
    await verifyHeldCacheTopologyAndPairFiles(root,lease,checked.request,pair);
  }finally{await closeRotationHandles(handles);}
}
