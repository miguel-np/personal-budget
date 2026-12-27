import type {PostbindCacheTopology,RestoreCacheTopologyRequest} from './restore-cache-enrollment-topology.js';
import {decodeApprovedRestoreRecord} from './approved-restore-journal-record.js';
import type {RunningCacheTopology} from './restore-cache-enrollment-topology.js';
import { mkdir,rm,type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import { assertApprovedRestoreOperationAuthority } from './approved-restore-review.js';
import { assertApprovedRestoreInstallJournal,assertApprovedRestoreInstallPlan,assertApprovedRestoreSwitchProgress,inspectApprovedRestoreJournal } from './approved-restore-journal.js';
import { assertCompletedWorkspacesClear } from './canonical-archive-workspace.js';
import { closeRotationHandles,fdPath,metadata,openMaintenanceParents,privateDirectory,sameIdentity,verifyDirectory,verifyRotationScope,type PrivateDirectory } from './maintenance-rotation-files.js';
import { canonicalApprovedRestoreInstallPlan,canonicalApprovedRestoreSwitchProgress,type RestoreInstallPlan,type RestoreSwitchProgress,type RestorePreservationOpenEvidence } from './approved-restore-journal-record.js';
import { inspectRestoreMoveProgress,type RestoreMoveReadback } from './restore-root-move-readback.js';
import { directoryIdentity,restoreOperationNames } from './restore-physical-roots.js';

const unavailable=()=>Error('Exact approved retained restore stage unavailable. Preserve existing copies and current data.');
declare const scopeBrand:unique symbol;
export interface ApprovedRestoreStageScope{readonly [scopeBrand]:true}
interface Binding{
  readonly root:string;readonly lease:ActualRuntimeLockLease;readonly permit:unknown;readonly journal:unknown;readonly safetyProof:unknown;
  readonly operationId:string;readonly scratch:PrivateDirectory;sealed:boolean;
}
const scopes=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function bindingFor(root:string,lease:unknown,permit:unknown,journal:unknown,safetyProof:unknown,scope:unknown):Binding{
  const binding=scope&&typeof scope==='object'?scopes.get(scope):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.permit!==permit||binding.journal!==journal||binding.safetyProof!==safetyProof)throw unavailable();
  return binding;
}
/** Create one deterministic private stage only from actual durable
 * install-planned and the exact verified original safety publication. */
export async function createApprovedRestoreStageScope(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,handles:FileHandle[]):Promise<{scope:ApprovedRestoreStageScope;scratch:PrivateDirectory}>{
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(attempted.has(authority.selectedContinuity))throw unavailable();
  attempted.add(authority.selectedContinuity);
  const plan=await assertApprovedRestoreInstallPlan(root,lease,journal,permit,safetyProof);
  if(plan.stage!==null)throw unavailable();
  const {assertPublishedRestoreSafety}=await import('./actual-backup.js');
  await assertPublishedRestoreSafety(root,lease,journal,safetyProof,permit);
  const checked=await assertApprovedRestoreInstallPlan(root,lease,journal,permit,safetyProof);
  if(checked.stage!==null||JSON.stringify(checked)!==JSON.stringify(plan))throw unavailable();
  const parents=await openMaintenanceParents(root,lease,handles);
  const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
  await assertCompletedWorkspacesClear(parents,backups);
  const operationId=authority.reservation.operationId,names=restoreOperationNames(operationId);
  if(await metadata(join(fdPath(parents.hardened.handle),names.preserved)))throw unavailable();
  const anchor=join(fdPath(parents.hardened.handle),names.stage);
  await mkdir(anchor,{mode:0o700});
  // If anchoring fails, the unknown directory is intentionally retained.
  const scratch=await privateDirectory(anchor,join(parents.hardened.canonical,names.stage),handles);
  const scope=Object.freeze(Object.create(null)) as ApprovedRestoreStageScope;
  scopes.set(scope,{root,lease,permit,journal,safetyProof,operationId,scratch,sealed:false});
  try{
    await verifyRotationScope(root,lease,parents,[backups,scratch]);
    await assertCompletedWorkspacesClear(parents,backups,scratch);
    await parents.hardened.handle.sync();
    return {scope,scratch};
  }catch(error){await discardOwnRestoreStage(root,lease,permit,journal,safetyProof,scope).catch(()=>undefined);throw error;}
}
/** Re-open only the exact positively owned stage from this actual same
 * permit/journal/safety scope. No raw basename or caller path can exempt
 * another stage from the full workspace fence. */
export async function assertApprovedRestoreStageScope(root:string,lease:unknown,permit:unknown,journal:unknown,safetyProof:unknown,scope:unknown,handles:FileHandle[]):Promise<PrivateDirectory>{
  const binding=bindingFor(root,lease,permit,journal,safetyProof,scope);
  await assertApprovedRestoreInstallJournal(root,lease,journal,permit,safetyProof);
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(authority.reservation.operationId!==binding.operationId)throw unavailable();
  const parents=await openMaintenanceParents(root,lease,handles),names=restoreOperationNames(binding.operationId);
  const scratch=await privateDirectory(join(fdPath(parents.hardened.handle),names.stage),join(parents.hardened.canonical,names.stage),handles);
  if(!sameIdentity(binding.scratch.info,scratch.info)||await metadata(join(fdPath(parents.hardened.handle),names.preserved)))throw unavailable();
  await verifyRotationScope(root,lease,parents,[scratch]);
  return scratch;
}
/** Only the exact newly owned, not-yet-sealed scratch can be retired after
 * an attempted private staging failure. Never remove an unknown replacement. */
export async function discardOwnRestoreStage(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,scope:unknown):Promise<void>{
  const binding=bindingFor(root,lease,permit,journal,safetyProof,scope);
  if(binding.sealed)throw unavailable();
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),names=restoreOperationNames(binding.operationId);
    const scratch=await privateDirectory(join(fdPath(parents.hardened.handle),names.stage),join(parents.hardened.canonical,names.stage),handles);
    if(!sameIdentity(binding.scratch.info,scratch.info))throw unavailable();
    await verifyRotationScope(root,lease,parents,[scratch]);await verifyDirectory(scratch);
    await rm(scratch.canonical,{recursive:true,force:false});await parents.hardened.handle.sync();
  }finally{
    scopes.delete(scope as object);
    // New handles belong only to this cleanup, never the caller's handles.
    await closeRotationHandles(handles);
  }
}
export function sealApprovedRestoreStageScope(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,scope:unknown):void{
  const binding=bindingFor(root,lease,permit,journal,safetyProof,scope);
  if(binding.sealed)throw unavailable();
  binding.sealed=true;
}

type MovementPhase='install-switching'|'preservation-open'|'install-moving'|'install-verified';
export interface ApprovedRestoreMovementScope{
  readonly operationId:string;readonly phase:MovementPhase;readonly install:RestoreInstallPlan;
  readonly progress:RestoreSwitchProgress;readonly progressRecorded:boolean;readonly topology:RestoreMoveReadback;
  readonly stage:PrivateDirectory;readonly preserved:PrivateDirectory;
}
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
async function movementJournal(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,stageProof:unknown,preservationProof:unknown,
  preservation:RestorePreservationOpenEvidence){
  const before=await inspectApprovedRestoreJournal(root,lease,journal);
  const preOpen=before.phase==='install-switching';
  const checked=await assertApprovedRestoreSwitchProgress(root,lease,journal,permit,safetyProof,stageProof,preOpen?undefined:preservationProof);
  if(checked.phase!==before.phase||!equal(checked.install,before.install)||!equal(checked.progress,before.switchProgress)||
    preOpen!==(checked.progress===null))throw unavailable();
  const phase=checked.phase;
  if(phase!=='install-switching'&&phase!=='preservation-open'&&phase!=='install-moving'&&phase!=='install-verified')throw unavailable();
  const install=canonicalApprovedRestoreInstallPlan(checked.install);
  if(!install.stage)throw unavailable();
  const progress=canonicalApprovedRestoreSwitchProgress(install,checked.progress??{...preservation,moves:[],completion:null});
  if(!equal(progress.hardenedRootIdentity,preservation.hardenedRootIdentity)||!equal(progress.preservedRootIdentity,preservation.preservedRootIdentity))throw unavailable();
  return {phase,install,progress,progressRecorded:checked.progress!==null} as const;
}
/** Only the exact sealed original stage and genuine same-operation
 * preservation anchor may coexist. No raw basename, structural proof or
 * generic workspace exception is accepted. The fixed topology is observed
 * from the exact durable journal (or explicitly unrecorded pre-08 scope). */
async function movementScopeAnchors(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,
  scope:unknown,stageProof:unknown,preservationProof:unknown,handles:FileHandle[],running?:RunningCacheTopology){
  const binding=bindingFor(root,lease,permit,journal,safetyProof,scope);
  if(!binding.sealed)throw unavailable();
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(authority.reservation.operationId!==binding.operationId)throw unavailable();
  // This independent lower-level proof validates the original exclusive
  // preserved anchor; it must never call back into archive/topology readback.
  const {assertApprovedRestorePreservationScope}=await import('./approved-restore-root-move.js');
  const preservation=running?await (await import('./approved-restore-move-intent.js')).assertApprovedRestorePreservationScopeAfterStart([root,lease,permit,journal,safetyProof,stageProof,preservationProof],running.scope,running.expectation,running.mountedProof):
    await assertApprovedRestorePreservationScope(root,lease,permit,journal,safetyProof,stageProof,preservationProof);
  if(!equal(preservation.hardenedRootIdentity,authority.reservation.directories.hardened))throw unavailable();
  const current=await movementJournal(root,lease,permit,journal,safetyProof,stageProof,preservationProof,preservation);
  const parents=await openMaintenanceParents(root,lease,handles),names=restoreOperationNames(binding.operationId);
  const open=(name:string)=>privateDirectory(join(fdPath(parents.hardened.handle),name),join(parents.hardened.canonical,name),handles);
  const stage=await open(names.stage),preserved=await open(names.preserved);
  if(!sameIdentity(binding.scratch.info,stage.info)||!equal(directoryIdentity(stage.info),current.install.stage!.rootIdentity)||
    !equal(directoryIdentity(parents.hardened.info),preservation.hardenedRootIdentity)||
    !equal(directoryIdentity(preserved.info),preservation.preservedRootIdentity))throw unavailable();
  await verifyRotationScope(root,lease,parents,[stage,preserved]);
  return Object.freeze({operationId:binding.operationId,...current,stage,preserved});
}
export async function assertApprovedRestoreStageScopeForMovement(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,
  scope:unknown,stageProof:unknown,preservationProof:unknown,handles:FileHandle[]):Promise<ApprovedRestoreMovementScope>{
  const current=await movementScopeAnchors(root,lease,permit,journal,safetyProof,scope,stageProof,preservationProof,handles);
  const topology=await inspectRestoreMoveProgress(root,lease,current.operationId,current.install,current.progress);
  if(!current.progressRecorded&&topology.state!=='exact_recorded')throw unavailable();
  return Object.freeze({...current,topology});
}

/** Cache-specific scope from the original actual sealed stage and genuine
 * active continuation. No raw basename or caller-supplied topology waiver. */
export async function assertApprovedRestoreStageScopeForCache(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,
  scope:unknown,stageProof:unknown,preservationProof:unknown,completionProof:unknown,continuationProof:unknown,handles:FileHandle[]){
  const {readApprovedRestoreCacheContinuationScope}=await import('./approved-restore-cache-continuation.js');
  const request=readApprovedRestoreCacheContinuationScope(root,lease,permit,journal,safetyProof,stageProof,preservationProof,completionProof,continuationProof);
  const current=request.postbind&&request.running?await postbindScopeAnchors(root,lease,permit,journal,safetyProof,scope,request.postbind,request.running,handles):
    await movementScopeAnchors(root,lease,permit,journal,safetyProof,scope,stageProof,preservationProof,handles,request.running);
  if(current.phase!=='install-verified'||!current.progressRecorded||current.operationId!==request.record.operationId||
    !equal(current.install,request.record.install)||!equal(current.progress,request.record.switchProgress))throw unavailable();
  const {verifyRestoreCacheTopology}=await import('./restore-cache-enrollment-topology.js');
  await verifyRestoreCacheTopology(root,lease,request);
  return Object.freeze({...current,request});
}

async function postbindPreserved(hard:PrivateDirectory,operationId:string,originalName:string,postbind:PostbindCacheTopology,handles:FileHandle[]):Promise<PrivateDirectory>{
  const open=(name:string)=>privateDirectory(join(fdPath(hard.handle),name),join(hard.canonical,name),handles);
  if(!postbind.history?.relocated)return open(originalName);
  const history=await open('.full-restore-history'),op=await privateDirectory(join(fdPath(history.handle),operationId),join(history.canonical,operationId),handles);
  if(!equal(directoryIdentity(history.info),postbind.history.record?.historyRootIdentity)||!equal(directoryIdentity(op.info),postbind.history.record?.historyOperationIdentity))throw unavailable();
  return privateDirectory(join(fdPath(op.handle),'preserved'),join(op.canonical,'preserved'),handles);
}
/** Fresh child-bound original retained stage and preserved roots. Journal
 * readback uses actual controller, not the old refusal proof. */
async function postbindScopeAnchors(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,scope:unknown,postbind:PostbindCacheTopology,running:RunningCacheTopology,handles:FileHandle[]){
  const binding=bindingFor(root,lease,permit,journal,safetyProof,scope);if(!binding.sealed)throw unavailable();
  const {assertApprovedRestorePreservationScopeAfterBind}=await import('./approved-restore-move-intent.js');
  const {readApprovedInstalledRestoreTranscriptAfterBind}=await import('./approved-restore-journal.js');
  const {assertApprovedRestoreOperationAfterBind}=await import('./approved-restore-review.js');
  const authority=await assertApprovedRestoreOperationAfterBind(postbind.scope,postbind.prebind,postbind.controller);
  if(authority.reservation.operationId!==binding.operationId)throw unavailable();
  const preservation=await assertApprovedRestorePreservationScopeAfterBind(postbind.scope,postbind.prebind,postbind.controller,running.expectation,running.mountedProof,postbind.history);
  const transcript=await readApprovedInstalledRestoreTranscriptAfterBind(postbind.scope,postbind.prebind,postbind.controller),record=decodeApprovedRestoreRecord(transcript.at(-1)!);
  if(!record.install?.stage||!record.switchProgress?.completion||record.phase!=='install-verified'||record.operationId!==binding.operationId)throw unavailable();
  const install=record.install,progress=record.switchProgress,parents=await openMaintenanceParents(root,lease,handles),names=restoreOperationNames(binding.operationId);
  const open=(name:string)=>privateDirectory(join(fdPath(parents.hardened.handle),name),join(parents.hardened.canonical,name),handles);
  const stage=await open(names.stage),preserved=await postbindPreserved(parents.hardened,binding.operationId,names.preserved,postbind,handles);
  if(!sameIdentity(binding.scratch.info,stage.info)||!equal(directoryIdentity(stage.info),install.stage!.rootIdentity)||
    !equal(directoryIdentity(parents.hardened.info),preservation.hardenedRootIdentity)||!equal(directoryIdentity(preserved.info),preservation.preservedRootIdentity)||
    !equal(progress.hardenedRootIdentity,preservation.hardenedRootIdentity)||!equal(progress.preservedRootIdentity,preservation.preservedRootIdentity))throw unavailable();
  await verifyRotationScope(root,lease,parents,[stage,preserved]);return Object.freeze({operationId:binding.operationId,phase:'install-verified' as const,install,progress,progressRecorded:true,stage,preserved});
}

/** Positive exact same sealed stage identity, now absent only after the
 * actual durable retirement writer removed it. No arbitrary stage waiver. */
export async function assertApprovedRestoreRetiredStageScope(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,scope:unknown,request:RestoreCacheTopologyRequest):Promise<void>{
  const b=bindingFor(root,lease,permit,journal,safetyProof,scope),history=request.postbind?.history,r=history?.record;
  if(!b.sealed||!history?.activeRetired||!r||!request.postbind?.historyScope||r.operationId!==b.operationId||!equal(directoryIdentity(b.scratch.info),r.stageRootIdentity))throw unavailable();
  const {verifyRetiredRestoreTopology}=await import('./approved-restore-retired-topology.js');await verifyRetiredRestoreTopology(root,lease,request);
}
