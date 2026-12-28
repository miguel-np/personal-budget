import { createHash } from 'node:crypto';
import { rm,statfs,unlink,writeFile,type FileHandle } from 'node:fs/promises';
import { basename,join } from 'node:path';
import type { ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import { observeApprovedRestorePreservedRoots } from './approved-restore-install-plan.js';
import { assertApprovedRestoreOperationAuthority } from './approved-restore-review.js';
import { assertApprovedRestoreInstallJournal,assertApprovedRestoreInstallPlan } from './approved-restore-journal.js';
import type { RestoreMovementArchiveReadback,RestoreMovementResultArchiveReadback } from './approved-restore-pair-readback.js';
import type { RestoreInstallPlan } from './approved-restore-journal-record.js';
import { assertApprovedRuntime,assertRuntimeContainer,hardenedPaths } from './actual-runtime-preflight.js';
import { createApprovedRestoreStageScope,assertApprovedRestoreStageScope,discardOwnRestoreStage,sealApprovedRestoreStageScope,type ApprovedRestoreStageScope } from './approved-restore-stage-scope.js';
import { prepareApprovedRestoreStageArchivePair,recheckApprovedRestoreStageArchivePair,recheckApprovedRestoreMovementArchivePair,recheckApprovedRestoreMovementResultArchivePair,recheckApprovedRestoreCacheArchivePair,type ApprovedRestoreStageArchivePair } from './full-restore-preflight.js';
import { buildPhysicalRestoreStage,recheckPhysicalRestoreStage,syncPhysicalRestoreStage,type PhysicalStageWitness } from './physical-restore-stage.js';
import type { RestorePreservedRoots,RestoreStagedRoots } from './restore-physical-roots.js';
import { assertCompletedWorkspacesClear,RetainedReviewScratchError,verifyExtracted } from './canonical-archive-workspace.js';
import { copyCiphertext,exactSidecar,openFixedArchivePair,recheckSourceBytes,type Readback } from './canonical-archive-source.js';
import { closeRotationHandles,fdPath,openMaintenanceParents,openPrivateFile,privateDirectory,readPrivateBytes,verifyDirectory,verifyPrivateFile,verifyRotationScope,type PrivateDirectory } from './maintenance-rotation-files.js';

const unavailable=()=>Error('Exact retained restore stage could not be established. Preserve all copies and current data.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
declare const stageBrand:unique symbol;
export interface ApprovedRestoreStagedPlanProof{readonly [stageBrand]:true}
type Authority=Awaited<ReturnType<typeof assertApprovedRestoreOperationAuthority>>;
interface Operation{
  readonly root:string;readonly lease:ActualRuntimeLockLease;readonly permit:unknown;readonly journal:unknown;readonly safetyProof:unknown;
  readonly authority:Authority;readonly preserved:RestorePreservedRoots;readonly pair:ApprovedRestoreStageArchivePair;readonly scope:ApprovedRestoreStageScope;
}
interface Binding extends Operation{readonly stage:RestoreStagedRoots}
const stages=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();

async function assertStopped(operation:Operation){
  const {root,lease,permit,authority}=operation,checked=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(checked.reservation!==authority.reservation||checked.selectedContinuity!==authority.selectedContinuity||checked.pausedProof!==authority.pausedProof)throw unavailable();
  const path=hardenedPaths(root).dataDirectory,runtime=await assertApprovedRuntime(root,path);
  if(runtime.identity.imageId!==authority.reservation.source.imageId||runtime.identity.platform!==authority.reservation.source.platform)throw unavailable();
  await assertRuntimeContainer(root,runtime,path,'stopped');
  return runtime;
}
async function checkPair(operation:Operation,observed?:Readback,physical?:PhysicalStageWitness):Promise<void>{
  const {root,lease,permit,journal,safetyProof,pair,scope}=operation;
  await recheckApprovedRestoreStageArchivePair(root,lease,permit,journal,safetyProof,pair,scope,observed,physical);
}
async function extractAndBuild(operation:Operation,scratch:PrivateDirectory,handles:FileHandle[]):Promise<RestoreStagedRoots>{
  const {root,lease,authority,preserved}=operation,source=authority.reservation.source;
  const runtime=await assertStopped(operation),parents=await openMaintenanceParents(root,lease,handles);
  const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
  await assertCompletedWorkspacesClear(parents,backups,scratch);
  const name=source.source.label,{archive,sidecar,key}=await openFixedArchivePair(parents,backups,name,BigInt(Number.MAX_SAFE_INTEGER),handles);
  const keyBytes=await readPrivateBytes(key);
  try{
    const space=await statfs(fdPath(scratch.handle),{bigint:true});
    if(space.bavail*space.bsize<archive.info.size*2n+16n*1024n*1024n)throw unavailable();
    const copy=join(scratch.canonical,name),digest=await copyCiphertext(archive,copy),sidecarBytes=await readPrivateBytes(sidecar);
    if(digest!==source.ciphertextDigest)throw unavailable();
    exactSidecar(sidecarBytes,name,digest);
    await writeFile(copy+'.sha256',sidecarBytes,{flag:'wx',mode:0o600});
    const copyFile=await openPrivateFile(join(fdPath(scratch.handle),name),BigInt(Number.MAX_SAFE_INTEGER),handles);
    const copySidecar=await openPrivateFile(join(fdPath(scratch.handle),name+'.sha256'),4096n,handles);
    const {extracted,manifestHash}=await verifyExtracted(root,copy,keyBytes,scratch,runtime,true,source.manifestDigest);
    const ownExtraction=await privateDirectory(join(fdPath(scratch.handle),basename(extracted.stage)),extracted.stage,handles);
    const observed:Readback={directories:[parents.local.info,parents.hardened.info,backups.info],files:[archive.info,sidecar.info,key.info],
      digest,manifestHash,keyHash:createHash('sha256').update(keyBytes).digest('hex'),runtime,context:null};
    await recheckSourceBytes(archive,sidecar,key,name,digest,keyBytes);
    await checkPair(operation,observed);
    const stage=await buildPhysicalRestoreStage(root,lease,authority.reservation.operationId,scratch,extracted,manifestHash,preserved);
    await verifyRotationScope(root,lease,parents,[backups,scratch,ownExtraction]);
    await verifyDirectory(ownExtraction);await verifyPrivateFile(copyFile);await verifyPrivateFile(copySidecar);
    // Retire only our exact extraction and copied encrypted input pair. The
    // retained stage now contains just the three physically verified roots.
    await rm(ownExtraction.canonical,{recursive:true,force:false});
    await unlink(copyFile.path);await unlink(copySidecar.path);
    await syncPhysicalRestoreStage(root,lease,authority.reservation.operationId,scratch,preserved,stage);
    await recheckSourceBytes(archive,sidecar,key,name,digest,keyBytes);
    await checkPair(operation,observed);
    return stage;
  }finally{keyBytes.fill(0);}
}
async function verifyBinding(binding:Binding,handles:FileHandle[]):Promise<RestoreInstallPlan>{
  const {root,lease,permit,journal,safetyProof,scope,authority,preserved,stage}=binding;
  const plan=await assertApprovedRestoreInstallJournal(root,lease,journal,permit,safetyProof);
  if(!equal(plan.preserved,preserved)||(plan.stage!==null&&!equal(plan.stage,stage)))throw unavailable();
  const scratch=await assertApprovedRestoreStageScope(root,lease,permit,journal,safetyProof,scope,handles);
  await assertStopped(binding);
  await checkPair(binding);
  await recheckPhysicalRestoreStage(root,lease,authority.reservation.operationId,scratch,preserved,stage);
  await assertStopped(binding);
  await recheckPhysicalRestoreStage(root,lease,authority.reservation.operationId,scratch,preserved,stage);
  await checkPair(binding,undefined,{preserved,stage});
  return Object.freeze({preserved,stage}) as RestoreInstallPlan;
}
/** Create and retain only an exact physically witnessed complete stage,
 * after genuine durable install-planned and verified safety. No live switch. */
export async function prepareApprovedRestoreStagedPlan(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown):Promise<ApprovedRestoreStagedPlanProof>{
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(attempted.has(authority.selectedContinuity))throw unavailable();
  attempted.add(authority.selectedContinuity);
  const plan=await assertApprovedRestoreInstallPlan(root,lease,journal,permit,safetyProof);
  if(plan.stage!==null||!equal(plan.preserved,await observeApprovedRestorePreservedRoots(root,lease,permit)))throw unavailable();
  const pair=await prepareApprovedRestoreStageArchivePair(root,lease,permit,journal,safetyProof);
  const handles:FileHandle[]=[];
  let scope:ApprovedRestoreStageScope|undefined;
  try{
    const created=await createApprovedRestoreStageScope(root,lease,permit,journal,safetyProof,handles);
    scope=created.scope;
    const operation:Operation={root,lease,permit,journal,safetyProof,authority,preserved:plan.preserved,pair,scope};
    const stage=await extractAndBuild(operation,created.scratch,handles),binding:Binding={...operation,stage};
    await verifyBinding(binding,handles);
    try{await closeRotationHandles(handles);}finally{handles.length=0;}
    sealApprovedRestoreStageScope(root,lease,permit,journal,safetyProof,scope);
    const proof=Object.freeze(Object.create(null)) as ApprovedRestoreStagedPlanProof;
    stages.set(proof,binding);
    return proof;
  }catch(error){
    if(scope)try{await discardOwnRestoreStage(root,lease,permit,journal,safetyProof,scope);}catch{throw new RetainedReviewScratchError();}
    throw error;
  }finally{await closeRotationHandles(handles);}
}
/** Re-read actual old/staged physical roots and exact original archive pair
 * before writing a durable stage or switching milestone. No installer
 * authority, live directory move or restart is returned. */
export async function assertApprovedRestoreStagedPlan(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,stageProof:unknown):Promise<RestoreInstallPlan>{
  const binding=stageProof&&typeof stageProof==='object'?stages.get(stageProof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.permit!==permit||binding.journal!==journal||binding.safetyProof!==safetyProof)throw unavailable();
  const handles:FileHandle[]=[];
  try{return await verifyBinding(binding,handles);}
  catch(error){stages.delete(stageProof as object);throw error;}
  finally{try{await closeRotationHandles(handles);}catch(error){stages.delete(stageProof as object);throw error;}}
}

/** Resolve the original genuine stage/pair proof for the distinct
 * post-preservation observation. This does not re-issue a stage, authorize
 * movement, claim parent fsync or certify that Actual is ready to start. */
export async function assertApprovedRestoreMovementArchiveScope(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,
  stageProof:unknown,preservationProof:unknown):Promise<RestoreMovementArchiveReadback>{
  const binding=stageProof&&typeof stageProof==='object'?stages.get(stageProof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.permit!==permit||binding.journal!==journal||binding.safetyProof!==safetyProof)throw unavailable();
  try{
    return await recheckApprovedRestoreMovementArchivePair(root,lease,permit,journal,safetyProof,binding.pair,binding.scope,stageProof,preservationProof);
  }catch(error){stages.delete(stageProof as object);throw error;}
}

/** Original same sealed stage/pair plus genuine consumed move observation.
 * No raw destination witness can receive the actual result readback. */
export async function assertApprovedRestoreMovementResultArchiveScope(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,
  stageProof:unknown,preservationProof:unknown,moveProof:unknown):Promise<RestoreMovementResultArchiveReadback>{
  const binding=stageProof&&typeof stageProof==='object'?stages.get(stageProof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.permit!==permit||binding.journal!==journal||binding.safetyProof!==safetyProof)throw unavailable();
  try{return await recheckApprovedRestoreMovementResultArchivePair(root,lease,permit,journal,safetyProof,binding.pair,binding.scope,stageProof,preservationProof,moveProof);}
  catch(error){stages.delete(stageProof as object);throw error;}
}

/** Exact original stage and pair under the actual active cache continuation. */
export async function assertApprovedRestoreCacheArchiveScope(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,stageProof:unknown,preservationProof:unknown,completionProof:unknown,continuationProof:unknown):Promise<void>{
  const binding=stageProof&&typeof stageProof==='object'?stages.get(stageProof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.permit!==permit||binding.journal!==journal||binding.safetyProof!==safetyProof)throw unavailable();
  try{await recheckApprovedRestoreCacheArchivePair(root,lease,permit,journal,safetyProof,binding.pair,binding.scope,stageProof,preservationProof,completionProof,continuationProof);}catch(error){stages.delete(stageProof as object);throw error;}
}
