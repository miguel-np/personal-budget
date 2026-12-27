import { realpath,type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalApprovedRestoreInstallPlan,canonicalApprovedRestoreSwitchProgress,type RestoreInstallPlan,type RestoreMoveIntentEvidence,type RestoreSwitchProgress } from './approved-restore-journal-record.js';
import { inspectRestoreMoveProgress } from './restore-root-move-readback.js';
import { directoryIdentity,physicalTreeWitness,restoreOperationNames,restoreRootNames,type RestorePhysicalTree } from './restore-physical-roots.js';
import { closeRotationHandles,fdPath,metadata,openMaintenanceParents,privateDirectory,sameIdentity,verifyRotationScope,type MaintenanceParents,type PrivateDirectory } from './maintenance-rotation-files.js';
import { assertRestoreTree,captureRestoreRoot,type RestoreTree } from './restore-tree-witness.js';

const unavailable=()=>Error('Exact physical restore move observation unavailable. Preserve all roots and journal; do not retry.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const stagedNames={actual:'staged-actual',appState:'staged-app',legacy:'staged-legacy'} as const;
declare const observationBrand:unique symbol;
/** Read-only evidence, never actual owner, intent, fsync or native authority. */
export interface RestoreMoveObservation{readonly [observationBrand]:true}
interface Observation {
  root:string;lease:unknown;operationId:string;plan:RestoreInstallPlan;prior:RestoreSwitchProgress;pending:RestoreSwitchProgress;
  intent:RestoreMoveIntentEvidence;parents:MaintenanceParents;stage:PrivateDirectory;preserved:PrivateDirectory;
  from:PrivateDirectory;to:PrivateDirectory;sourceName:string;targetName:string;source:PrivateDirectory;tree:RestoreTree;
  handles:FileHandle[];busy:boolean;finished:boolean;destination?:RestorePhysicalTree;
}
const observations=new WeakMap<object,Observation>();
function binding(root:string,lease:unknown,token:unknown):Observation{
  const found=token&&typeof token==='object'?observations.get(token):undefined;
  if(!found||found.root!==root||found.lease!==lease)throw unavailable();
  return found;
}
async function recheckParents(b:Observation):Promise<void>{
  await verifyRotationScope(b.root,b.lease,b.parents,[b.stage,b.preserved]);
}
async function beforeTree(b:Observation):Promise<void>{
  await recheckParents(b);
  if(await metadata(join(fdPath(b.to.handle),b.targetName)))throw unavailable();
  const tree=await captureRestoreRoot(b.source);
  if(!equal(physicalTreeWitness(tree),b.intent.source))throw unavailable();
  // Before movement even the root metadata must match its original witness.
  assertRestoreTree(b.tree,tree,true);
  await recheckParents(b);
  if(await metadata(join(fdPath(b.to.handle),b.targetName)))throw unavailable();
}
function parseProgress(b:Observation,input:unknown,allowPrior:boolean):'prior'|'pending'{
  const progress=canonicalApprovedRestoreSwitchProgress(b.plan,input);
  if(allowPrior&&equal(progress,b.prior))return 'prior';
  if(equal(progress,b.pending))return 'pending';
  throw unavailable();
}
async function topology(b:Observation,progress:RestoreSwitchProgress,state:'exact_recorded'|'pending_before'|'pending_after_unverified'):Promise<void>{
  if((await inspectRestoreMoveProgress(b.root,b.lease,b.operationId,b.plan,progress)).state!==state)throw unavailable();
}
async function finishBefore(b:Observation,input:unknown):Promise<RestoreMoveIntentEvidence>{
  const mode=parseProgress(b,input,true);
  await topology(b,mode==='prior'?b.prior:b.pending,mode==='prior'?'exact_recorded':'pending_before');
  await beforeTree(b);
  return structuredClone(b.intent);
}
/** Capture the fixed next source and its parent/target anchors, retaining
 * descriptors for subsequent readback. The journal and actual native
 * capability must be authenticated separately; this cannot authorize an
 * operation, create a directory, or expose a descriptor to a caller. */
export async function observeRestoreMoveBefore(root:string,lease:unknown,operationId:string,planInput:unknown,progressInput:unknown):Promise<RestoreMoveObservation>{
  const plan=canonicalApprovedRestoreInstallPlan(planInput),prior=canonicalApprovedRestoreSwitchProgress(plan,progressInput);
  const observed=await inspectRestoreMoveProgress(root,lease,operationId,plan,prior);
  if(!plan.stage||observed.state!=='exact_recorded'||!observed.next)throw unavailable();
  const step=observed.next,sourceTree=step.action==='preserve'?plan.preserved[step.root]:plan.stage[step.root];
  const intent={hardenedRootIdentity:prior.hardenedRootIdentity,preservedRootIdentity:prior.preservedRootIdentity,...step,source:sourceTree};
  const pending=canonicalApprovedRestoreSwitchProgress(plan,{...prior,moves:[...prior.moves,{...step,source:sourceTree,result:null}]});
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),names=restoreOperationNames(operationId);
    const open=(name:string)=>privateDirectory(join(fdPath(parents.hardened.handle),name),join(parents.hardened.canonical,name),handles);
    const stage=await open(names.stage),preserved=await open(names.preserved);
    if(!equal(directoryIdentity(parents.hardened.info),prior.hardenedRootIdentity)||
      !equal(directoryIdentity(stage.info),plan.stage.rootIdentity)||!equal(directoryIdentity(preserved.info),prior.preservedRootIdentity))throw unavailable();
    const from=step.action==='preserve'?parents.hardened:stage,to=step.action==='preserve'?preserved:parents.hardened;
    const sourceName=step.action==='preserve'?restoreRootNames[step.root]:stagedNames[step.root],targetName=restoreRootNames[step.root];
    const source=await privateDirectory(join(fdPath(from.handle),sourceName),join(from.canonical,sourceName),handles);
    const tree=await captureRestoreRoot(source);
    const current:Observation={root,lease,operationId,plan,prior,pending,intent,parents,stage,preserved,from,to,sourceName,targetName,source,tree,handles,busy:false,finished:false};
    await finishBefore(current,prior);
    const token=Object.freeze(Object.create(null)) as RestoreMoveObservation;
    observations.set(token,current);
    return token;
  }catch(error){await closeRotationHandles(handles);throw error;}
}
export async function recheckObservedRestoreMoveBefore(root:string,lease:unknown,token:unknown,progress:unknown):Promise<RestoreMoveIntentEvidence>{
  const b=binding(root,lease,token);
  if(b.busy||b.finished)throw unavailable();
  b.busy=true;
  try{return await finishBefore(b,progress);}
  catch(error){b.finished=true;throw error;}
  finally{b.busy=false;}
}
async function afterTree(b:Observation):Promise<RestorePhysicalTree>{
  const handles:FileHandle[]=[];
  try{
    await recheckParents(b);
    if(await metadata(join(fdPath(b.from.handle),b.sourceName)))throw unavailable();
    const destination=await privateDirectory(join(fdPath(b.to.handle),b.targetName),join(b.to.canonical,b.targetName),handles);
    const tree=await captureRestoreRoot(destination);
    assertRestoreTree(b.tree,tree,true);
    const prior=b.tree.get('')?.stat,current=tree.get('')?.stat;
    if(!prior||!current||prior.size!==current.size||prior.nlink!==current.nlink||prior.mtimeNs!==current.mtimeNs)throw unavailable();
    // Same retained source descriptor must now name the exact destination.
    if(!sameIdentity(b.source.info,await b.source.handle.stat({bigint:true}))||
      !sameIdentity(b.source.info,destination.info)||await realpath(fdPath(b.source.handle))!==destination.canonical)throw unavailable();
    await verifyRotationScope(b.root,b.lease,b.parents,[b.stage,b.preserved,destination]);
    if(await metadata(join(fdPath(b.from.handle),b.sourceName)))throw unavailable();
    return physicalTreeWitness(tree);
  }finally{await closeRotationHandles(handles);}
}
/** A one-use physical observation of a move already made elsewhere. Unlike
 * a content-only pending-after classification it checks every descendant
 * identity, digest and metadata. No parent fsync or mover result is claimed. */
export async function observeRestoreMoveAfter(root:string,lease:unknown,token:unknown,progress:unknown):Promise<RestorePhysicalTree>{
  const b=binding(root,lease,token);
  if(b.busy||b.finished)throw unavailable();
  b.busy=true;b.finished=true;
  try{
    parseProgress(b,progress,false);
    await topology(b,b.pending,'pending_after_unverified');
    const first=await afterTree(b);
    await topology(b,b.pending,'pending_after_unverified');
    const last=await afterTree(b);
    if(!equal(first,last))throw unavailable();
    b.destination=structuredClone(last);
    return last;
  }finally{b.busy=false;}
}
/** Repeat the exact successful readback immediately before a future
 * durable result append. Drift poisons this observation rather than
 * authorizing a second movement. No fsync or native authority is implied. */
export async function recheckObservedRestoreMoveAfter(root:string,lease:unknown,token:unknown,progress:unknown):Promise<RestorePhysicalTree>{
  const b=binding(root,lease,token);
  if(b.busy||!b.finished||!b.destination)throw unavailable();
  b.busy=true;
  try{
    parseProgress(b,progress,false);
    await topology(b,b.pending,'pending_after_unverified');
    const current=await afterTree(b);
    if(!equal(current,b.destination))throw unavailable();
    return current;
  }catch(error){delete b.destination;throw error;}
  finally{b.busy=false;}
}
/** Close only the descriptors opened by this observation. No filesystem
 * entry is removed, no actual operation is resumed or retried. */
export async function releaseRestoreMoveObservation(root:string,lease:unknown,token:unknown):Promise<void>{
  const b=binding(root,lease,token);
  if(b.busy)throw unavailable();
  observations.delete(token as object);
  await closeRotationHandles(b.handles);
}
