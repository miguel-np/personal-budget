import type {HistoryActiveTopology} from './approved-restore-history-retirement.js';
import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from './approved-restore-api-prebind.js';
import type {RunningExecutionScope} from './approved-restore-mounted-actual.js';
import {mkdir,type FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import type {ActualRuntimeLockLease} from './actual-runtime-lock.mjs';
import {assertApprovedRuntimeOwnerLease} from './actual-runtime-lock.mjs';
import {assertApprovedRestoreOperationAuthority} from './approved-restore-review.js';
import {assertApprovedRestoreStagedPlan,assertApprovedRestoreMovementArchiveScope} from './approved-restore-retained-stage.js';
import {assertApprovedRestoreSwitchProgress,assertApprovedRestorePendingMoveJournal} from './approved-restore-journal.js';
import {assertApprovedRuntime,assertEnrollment,assertRuntimeContainer,assertExactStoppedRuntimeContainer,existingActualContainer,readApprovedLocalConfig} from './actual-runtime-preflight.js';
import {verifyApprovedRestoreRenameHelper} from './restore-rename-helper.mjs';
import {closeRotationHandles,fdPath,listBoundedNames,metadata,openMaintenanceParents,privateDirectory,verifyRotationScope} from './maintenance-rotation-files.js';
import {directoryIdentity,restoreOperationNames} from './restore-physical-roots.js';
import {observeRestoreMoveBefore,recheckObservedRestoreMoveBefore,releaseRestoreMoveObservation,type RestoreMoveObservation} from './restore-root-move-observation.js';
import type {RestoreInstallPlan,RestoreMoveIntentEvidence,RestorePreservationOpenEvidence,RestoreSwitchProgress} from './approved-restore-journal-record.js';
import type {ApprovedRestorePreservationProof,ApprovedRestoreRootMoveProof} from './approved-restore-root-move.js';

export type InitialRestoreMoveScope=[root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,stageProof:unknown];
export type RestoreMoveScope=[...InitialRestoreMoveScope,preservationProof:unknown];
type Owner=Awaited<ReturnType<typeof assertApprovedRuntimeOwnerLease>>;
type Authority=Awaited<ReturnType<typeof assertApprovedRestoreOperationAuthority>>;
type Stopped={readonly containerId:string;readonly owner:Owner;readonly operation:Authority};
const unavailable=()=>Error('Exact approved restore move authority unavailable. Preserve the journal and all roots; do not retry.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const exact=(a:readonly unknown[],b:readonly unknown[])=>a.length===b.length&&a.every((value,index)=>value===b[index]);
interface PreservationBinding{
  readonly scope:InitialRestoreMoveScope;readonly nativeHelper:unknown;readonly stopped:Stopped;
  readonly evidence:RestorePreservationOpenEvidence;readonly plan:RestoreInstallPlan;failed:boolean;busy:boolean;pending?:MoveBinding;
}
interface MoveBinding{
  readonly scope:RestoreMoveScope;readonly preservation:PreservationBinding;readonly nativeHelper:unknown;
  readonly observation:RestoreMoveObservation;readonly intent:RestoreMoveIntentEvidence;readonly prior:RestoreSwitchProgress;
  readonly proof:ApprovedRestoreRootMoveProof;consumed:boolean;busy:boolean;failed:boolean;
}
const preservationBindings=new WeakMap<object,PreservationBinding>(),moveBindings=new WeakMap<object,MoveBinding>(),attempted=new WeakSet<object>();
function preservation(scope:RestoreMoveScope):PreservationBinding{
  const proof=scope[6],binding=proof&&typeof proof==='object'?preservationBindings.get(proof):undefined;
  if(!binding||binding.failed||!exact(binding.scope,scope.slice(0,6)))throw unavailable();return binding;
}
function move(scope:RestoreMoveScope,proof:unknown):MoveBinding{
  const b=proof&&typeof proof==='object'?moveBindings.get(proof):undefined;
  if(!b||b.failed||!exact(b.scope,scope)||preservation(scope)!==b.preservation||b.preservation.pending!==b)throw unavailable();return b;
}
function sameOperation(a:Authority,b:Authority):boolean{
  return a.reservation===b.reservation&&a.selectedContinuity===b.selectedContinuity&&a.pausedProof===b.pausedProof;
}
/** Capture original stopped approved container while live data still exists.
 * Subsequent moves can temporarily remove its bind source; do not call the
 * ordinary approved runtime data-existence assertion in that interval. */
async function stopped(scope:InitialRestoreMoveScope,original?:Stopped):Promise<Stopped>{
  const [root,lease,permit]=scope,operation=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  const owner=await assertApprovedRuntimeOwnerLease(root,lease,operation.reservation.ownerBootId);
  const config=await readApprovedLocalConfig(root);
  if(config.dataDirectory!==join(root,'.local','hardened','actual-server-data')||config.runtime.identity.imageId!==owner.imageId||
    config.runtime.identity.platform!==owner.platform||original&&(!sameOperation(operation,original.operation)||owner!==original.owner))throw unavailable();
  if(!original){const runtime=await assertApprovedRuntime(root,config.dataDirectory);
    if(!equal(runtime.identity,config.runtime.identity))throw unavailable();}
  else await assertEnrollment(root,config.runtime);
  let containerId:string;
  if(original){
    containerId=original.containerId;
    await assertExactStoppedRuntimeContainer(root,config.runtime,config.dataDirectory,containerId);
  }else{
    const observed=await existingActualContainer(root);
    if(!observed||!/^[a-f0-9]{64}$/u.test(observed))throw unavailable();
    containerId=observed;await assertRuntimeContainer(root,config.runtime,config.dataDirectory,'stopped');
    if(await existingActualContainer(root)!==containerId)throw unavailable();
  }
  if(await assertApprovedRuntimeOwnerLease(root,lease,operation.reservation.ownerBootId)!==owner||
    !sameOperation(operation,await assertApprovedRestoreOperationAuthority(root,lease,permit)))throw unavailable();
  return {containerId,owner,operation};
}
export async function assertApprovedRestoreOriginalStoppedContainer(...scope:RestoreMoveScope):Promise<string>{
  const b=preservation(scope);return (await stopped(b.scope,b.stopped)).containerId;
}
async function anchor(scope:RestoreMoveScope,b:PreservationBinding,empty=false):Promise<RestorePreservationOpenEvidence>{
  const [root,lease]=scope,handles:FileHandle[]=[];
  try{
    await stopped(b.scope,b.stopped);
    const parents=await openMaintenanceParents(root,lease,handles),names=restoreOperationNames(b.stopped.operation.reservation.operationId);
    const preserved=await privateDirectory(join(fdPath(parents.hardened.handle),names.preserved),join(parents.hardened.canonical,names.preserved),handles);
    const evidence={hardenedRootIdentity:directoryIdentity(parents.hardened.info),preservedRootIdentity:directoryIdentity(preserved.info)};
    if(!equal(evidence,b.evidence)||empty&&(await listBoundedNames(preserved,1)).length!==0)throw unavailable();
    await verifyRotationScope(root,lease,parents,[preserved]);await stopped(b.scope,b.stopped);
    await verifyRotationScope(root,lease,parents,[preserved]);return structuredClone(evidence);
  }finally{await closeRotationHandles(handles);}
}
/** Low-level anchor only, intentionally not a recursive held-pair assertion. */
export async function assertApprovedRestorePreservationScope(...scope:RestoreMoveScope):Promise<RestorePreservationOpenEvidence>{
  const b=preservation(scope);return anchor(scope,b);
}
export async function assertApprovedRestorePreservationOpen(...scope:RestoreMoveScope):Promise<RestorePreservationOpenEvidence>{
  const b=preservation(scope),evidence=await anchor(scope,b,true);
  const pair=await assertApprovedRestoreMovementArchiveScope(...scope);
  if(pair.phase!=='install-switching'||pair.progress!==null||pair.state!=='preservation_open_unrecorded')throw unavailable();
  return evidence;
}
export async function prepareApprovedRestorePreservation(...args:[...InitialRestoreMoveScope,nativeHelper:unknown]):Promise<ApprovedRestorePreservationProof>{
  const scope=args.slice(0,6) as InitialRestoreMoveScope,nativeHelper=args[6],[root,lease,permit,journal,safety,stage]=scope;
  if(!stage||typeof stage!=='object'||attempted.has(stage))throw unavailable();
  const original=await stopped(scope),before=await assertApprovedRestoreSwitchProgress(root,lease,journal,permit,safety,stage,undefined);
  if(before.phase!=='install-switching'||before.progress!==null||!before.install.stage||
    !equal(before.install,await assertApprovedRestoreStagedPlan(...scope)))throw unavailable();
  await verifyApprovedRestoreRenameHelper(root,lease,nativeHelper);
  if(attempted.has(stage))throw unavailable();attempted.add(stage);
  const handles:FileHandle[]=[];let proof:ApprovedRestorePreservationProof|undefined;
  try{
    const parents=await openMaintenanceParents(root,lease,handles),name=restoreOperationNames(original.operation.reservation.operationId).preserved;
    const target=join(fdPath(parents.hardened.handle),name);
    if(await metadata(target)||!equal(directoryIdentity(parents.hardened.info),original.operation.reservation.directories.hardened))throw unavailable();
    await stopped(scope,original);await verifyApprovedRestoreRenameHelper(root,lease,nativeHelper);
    await verifyRotationScope(root,lease,parents);
    if(!equal(before.install,await assertApprovedRestoreStagedPlan(...scope)))throw unavailable();
    // Exclusive deterministic directory; no replacement, cleanup or retry.
    await mkdir(target,{mode:0o700});await parents.hardened.handle.sync();
    const opened=await privateDirectory(target,join(parents.hardened.canonical,name),handles);
    const evidence={hardenedRootIdentity:directoryIdentity(parents.hardened.info),preservedRootIdentity:directoryIdentity(opened.info)};
    proof=Object.freeze(Object.create(null)) as ApprovedRestorePreservationProof;
    const b:PreservationBinding={scope:Object.freeze([...scope]) as InitialRestoreMoveScope,nativeHelper,stopped:original,evidence,plan:before.install,failed:false,busy:false};
    preservationBindings.set(proof,b);
    await assertApprovedRestorePreservationOpen(...scope,proof);
    await closeRotationHandles(handles);handles.length=0;return proof;
  }catch(error){if(proof)preservationBindings.delete(proof);throw error;}
  finally{await closeRotationHandles(handles);}
}
async function readProgress(scope:RestoreMoveScope,b:PreservationBinding){
  const [root,lease,permit,journal,safety,stage,preserved]=scope;
  await stopped(b.scope,b.stopped);
  const result=await assertApprovedRestoreSwitchProgress(root,lease,journal,permit,safety,stage,preserved);
  if(!result.progress||!equal(result.install,b.plan))throw unavailable();return result;
}
function pendingMatches(b:MoveBinding,progress:RestoreSwitchProgress):boolean{
  const last=progress.moves.at(-1);
  return progress.moves.length===b.prior.moves.length+1&&equal(progress.moves.slice(0,-1),b.prior.moves)&&
    Boolean(last&&last.action===b.intent.action&&last.root===b.intent.root&&equal(last.source,b.intent.source)&&last.result===null);
}
async function exactPending(scope:RestoreMoveScope,b:MoveBinding){
  const [root,lease,permit,journal,safety,stage,preserved]=scope;
  await stopped(b.preservation.scope,b.preservation.stopped);
  const current=await assertApprovedRestorePendingMoveJournal(root,lease,journal,permit,safety,stage,preserved,b.proof);
  if(!equal(current.install,b.preservation.plan)||!pendingMatches(b,current.progress)||!equal(current.intent,b.intent))throw unavailable();
  return current.progress;
}
/** Prepare one actual source observation from exact durable prior topology. */
export async function prepareApprovedRestoreRootMove(...args:[...RestoreMoveScope,nativeHelper:unknown]):Promise<ApprovedRestoreRootMoveProof>{
  const scope=args.slice(0,7) as RestoreMoveScope,nativeHelper=args[7],b=preservation(scope),[root,lease]=scope;
  if(b.busy||b.pending||nativeHelper!==b.nativeHelper)throw unavailable();b.busy=true;
  let observation:RestoreMoveObservation|undefined;
  try{
    await verifyApprovedRestoreRenameHelper(root,lease,nativeHelper);
    const current=await readProgress(scope,b),progress=current.progress!;
    const pair=await assertApprovedRestoreMovementArchiveScope(...scope);
    if(pair.state!=='exact_recorded'||!pair.next||!equal(pair.progress,progress)||progress.completion||progress.moves.length>=6)throw unavailable();
    observation=await observeRestoreMoveBefore(root,lease,b.stopped.operation.reservation.operationId,b.plan,progress);
    const intent=await recheckObservedRestoreMoveBefore(root,lease,observation,progress);
    const again=await assertApprovedRestoreMovementArchiveScope(...scope);
    if(!equal(again,pair)||!equal(await recheckObservedRestoreMoveBefore(root,lease,observation,progress),intent))throw unavailable();
    const proof=Object.freeze(Object.create(null)) as ApprovedRestoreRootMoveProof;
    const entry:MoveBinding={scope:Object.freeze([...scope]) as RestoreMoveScope,preservation:b,nativeHelper,observation,intent,prior:progress,proof,consumed:false,busy:false,failed:false};
    moveBindings.set(proof,entry);b.pending=entry;return proof;
  }catch(error){b.failed=true;if(observation)await releaseRestoreMoveObservation(root,lease,observation).catch(()=>undefined);throw error;}
  finally{b.busy=false;}
}
async function checkIntent(scope:RestoreMoveScope,b:MoveBinding,requirePending=false):Promise<RestoreMoveIntentEvidence>{
  const [root,lease]=scope;
  await verifyApprovedRestoreRenameHelper(root,lease,b.nativeHelper);
  const current=await readProgress(scope,b.preservation),progress=current.progress!;
  const pending=pendingMatches(b,progress);
  if(requirePending&&!pending||!pending&&!equal(progress,b.prior))throw unavailable();
  if(pending&&!equal(progress,await exactPending(scope,b)))throw unavailable();
  const pair=await assertApprovedRestoreMovementArchiveScope(...scope);
  if(!equal(pair.progress,progress)||pair.state!==(pending?'pending_before':'exact_recorded'))throw unavailable();
  const intent=await recheckObservedRestoreMoveBefore(root,lease,b.observation,progress);
  if(!equal(intent,b.intent))throw unavailable();return intent;
}
export async function assertApprovedRestoreRootMoveIntent(...args:[...RestoreMoveScope,proof:unknown]):Promise<RestoreMoveIntentEvidence>{
  const scope=args.slice(0,7) as RestoreMoveScope,b=move(scope,args[7]);
  if(b.busy||b.consumed)throw unavailable();b.busy=true;
  try{return await checkIntent(scope,b);}
  catch(error){b.failed=true;b.preservation.failed=true;throw error;}
  finally{b.busy=false;}
}
function nativeBinding(root:string,lease:unknown,nativeHelper:unknown,permit:unknown,journal:unknown,proof:unknown):MoveBinding{
  const b=proof&&typeof proof==='object'?moveBindings.get(proof):undefined;
  if(!b||b.scope[0]!==root||b.scope[1]!==lease||b.scope[2]!==permit||b.scope[3]!==journal||b.nativeHelper!==nativeHelper||
    move(b.scope,proof)!==b||b.busy)throw unavailable();return b;
}
function projection(b:MoveBinding){
  const {intent,preservation}=b;
  if(!preservation.plan.stage)throw unavailable();
  return Object.freeze({operationId:preservation.stopped.operation.reservation.operationId,action:intent.action,root:intent.root,
    source:Object.freeze({dev:intent.source.identity.dev,ino:intent.source.identity.ino}),hardenedRootIdentity:intent.hardenedRootIdentity,
    stageRootIdentity:preservation.plan.stage.rootIdentity,preservedRootIdentity:intent.preservedRootIdentity});
}
/** Only the exact native adapter may consume this once, after the actual
 * durable journal names the same prior observation and immutable move. */
export async function consumeApprovedRestoreRootMoveExecution(root:string,lease:unknown,nativeHelper:unknown,permit:unknown,journal:unknown,proof:unknown){
  const b=nativeBinding(root,lease,nativeHelper,permit,journal,proof);
  if(b.consumed)throw unavailable();b.consumed=true;b.busy=true;
  try{await checkIntent(b.scope,b,true);return projection(b);}
  catch(error){b.failed=true;b.preservation.failed=true;throw error;}
  finally{b.busy=false;}
}
export async function recheckConsumedApprovedRestoreRootMoveExecution(root:string,lease:unknown,nativeHelper:unknown,permit:unknown,journal:unknown,proof:unknown){
  const b=nativeBinding(root,lease,nativeHelper,permit,journal,proof);
  if(!b.consumed)throw unavailable();b.busy=true;
  try{await checkIntent(b.scope,b,true);return projection(b);}
  catch(error){b.failed=true;b.preservation.failed=true;throw error;}
  finally{b.busy=false;}
}
/** Post-native result path: only exact still-pending durable intent; no
 * pre-move topology claim after the source has changed physical location. */
export async function assertApprovedRestorePendingMove(...args:[...RestoreMoveScope,proof:unknown]){
  const scope=args.slice(0,7) as RestoreMoveScope,b=move(scope,args[7]);
  if(!b.consumed||b.busy)throw unavailable();
  const progress=await exactPending(scope,b);
  return Object.freeze({observation:b.observation,intent:structuredClone(b.intent),nativeHelper:b.nativeHelper,progress});
}
export async function poisonApprovedRestorePendingMove(...args:[...RestoreMoveScope,proof:unknown]):Promise<void>{
  const scope=args.slice(0,7) as RestoreMoveScope,proof=args[7],b=proof&&typeof proof==='object'?moveBindings.get(proof):undefined;
  if(!b||!exact(b.scope,scope)||b.busy)throw unavailable();
  b.failed=true;b.preservation.failed=true;
  await releaseRestoreMoveObservation(scope[0],scope[1],b.observation).catch(()=>undefined);
}
export async function releaseApprovedRestoreRecordedMove(...scope:RestoreMoveScope):Promise<void>{
  const b=preservation(scope),pending=b.pending;
  if(!pending||!pending.consumed||pending.busy||pending.failed)throw unavailable();
  const current=await readProgress(scope,b),progress=current.progress!,last=progress.moves.at(-1);
  if(progress.moves.length!==pending.prior.moves.length+1||!equal(progress.moves.slice(0,-1),pending.prior.moves)||!last?.result||
    last.action!==pending.intent.action||last.root!==pending.intent.root||!equal(last.source,pending.intent.source))throw unavailable();
  const pair=await assertApprovedRestoreMovementArchiveScope(...scope);
  if(pair.state!=='exact_recorded'||!equal(pair.progress,progress))throw unavailable();
  await releaseRestoreMoveObservation(scope[0],scope[1],pending.observation);moveBindings.delete(pending.proof);delete b.pending;
}

/** Exact original native artifact; never accept a second independently
 * prepared artifact as authority for the same planned switch. */
export async function assertApprovedRestorePreservationNativeHelper(...args:[...RestoreMoveScope,nativeHelper:unknown]):Promise<void>{
  const scope=args.slice(0,7) as RestoreMoveScope,b=preservation(scope);
  if(b.nativeHelper!==args[7]||b.pending||b.busy)throw unavailable();
  await verifyApprovedRestoreRenameHelper(scope[0],scope[1],b.nativeHelper);
  await stopped(b.scope,b.stopped);
}

/** Exact original preserved anchor after the fixed actual start. A genuine
 * mounted proof is mandatory; the old stopped guard is never reapplied. */
export async function assertApprovedRestorePreservationScopeAfterStart(scope:RestoreMoveScope,runningScope:RunningExecutionScope,expectation:unknown,mountedProof:unknown):Promise<RestorePreservationOpenEvidence>{
  const b=preservation(scope);if(!scope.every((value,index)=>value===runningScope[index]))throw unavailable();
  const {assertApprovedRestoreMountedActual}=await import('./approved-restore-mounted-actual.js');
  const running=await assertApprovedRestoreMountedActual(...runningScope,expectation,mountedProof);
  if(running.containerId!==b.stopped.containerId)throw unavailable();
  const [root,lease,permit]=scope,authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(!sameOperation(authority,b.stopped.operation)||await assertApprovedRuntimeOwnerLease(root,lease,authority.reservation.ownerBootId)!==b.stopped.owner)throw unavailable();
  const handles:FileHandle[]=[];
  try{const parents=await openMaintenanceParents(root,lease,handles),names=restoreOperationNames(authority.reservation.operationId);
    const preserved=await privateDirectory(join(fdPath(parents.hardened.handle),names.preserved),join(parents.hardened.canonical,names.preserved),handles);
    const evidence={hardenedRootIdentity:directoryIdentity(parents.hardened.info),preservedRootIdentity:directoryIdentity(preserved.info)};
    if(!equal(evidence,b.evidence))throw unavailable();await verifyRotationScope(root,lease,parents,[preserved]);
    if(!equal(running,await assertApprovedRestoreMountedActual(...runningScope,expectation,mountedProof)))throw unavailable();
    await verifyRotationScope(root,lease,parents,[preserved]);return evidence;
  }finally{await closeRotationHandles(handles);}
}

/** Original preserved anchor after the actual fresh fenced API bind. The
 * same original owner/operation and held mounted generation remain mandatory. */
export async function assertApprovedRestorePreservationScopeAfterBind(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,expectation:unknown,mountedProof:unknown,history?:HistoryActiveTopology):Promise<RestorePreservationOpenEvidence>{
  const original=scope.slice(0,7) as RestoreMoveScope,b=preservation(original),[root,lease]=scope;
  const {assertApprovedRestoreMountedActualAfterBind}=await import('./approved-restore-mounted-actual.js');
  const {assertApprovedRestoreOperationAfterBind}=await import('./approved-restore-review.js');
  const authority=await assertApprovedRestoreOperationAfterBind(scope,prebind,controller),running=await assertApprovedRestoreMountedActualAfterBind(scope,prebind,controller,expectation,mountedProof);
  if(!sameOperation(authority,b.stopped.operation)||running.containerId!==b.stopped.containerId||await assertApprovedRuntimeOwnerLease(root,lease,authority.reservation.ownerBootId)!==b.stopped.owner)throw unavailable();
  const handles:FileHandle[]=[];
  try{const parents=await openMaintenanceParents(root,lease,handles),names=restoreOperationNames(authority.reservation.operationId);
    let parent=parents.hardened,preservedName=names.preserved;
    if(history?.relocated){
      if(!history.record||history.record.operationId!==authority.reservation.operationId||await metadata(join(fdPath(parent.handle),names.preserved)))throw unavailable();
      const historyRoot=await privateDirectory(join(fdPath(parent.handle),'.full-restore-history'),join(parent.canonical,'.full-restore-history'),handles);
      parent=await privateDirectory(join(fdPath(historyRoot.handle),history.record.operationId),join(historyRoot.canonical,history.record.operationId),handles);
      if(!equal(directoryIdentity(historyRoot.info),history.record.historyRootIdentity)||!equal(directoryIdentity(parent.info),history.record.historyOperationIdentity))throw unavailable();preservedName='preserved';
    }
    const preserved=await privateDirectory(join(fdPath(parent.handle),preservedName),join(parent.canonical,preservedName),handles);
    const evidence={hardenedRootIdentity:directoryIdentity(parents.hardened.info),preservedRootIdentity:directoryIdentity(preserved.info)};
    if(!equal(evidence,b.evidence))throw unavailable();await verifyRotationScope(root,lease,parents,[preserved]);
    if(!equal(running,await assertApprovedRestoreMountedActualAfterBind(scope,prebind,controller,expectation,mountedProof)))throw unavailable();
    await verifyRotationScope(root,lease,parents,[preserved]);return evidence;
  }finally{await closeRotationHandles(handles);}
}
