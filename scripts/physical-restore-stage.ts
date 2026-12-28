import { constants } from 'node:fs';
import { cp,lstat,open,realpath,statfs,type FileHandle } from 'node:fs/promises';
import { basename,dirname,join } from 'node:path';
import type { ExtractedBackupBundle } from './backup-bundle-validation.js';
import { assertPristineRestoreSdkCache } from './restore-sdk-cache-policy.js';
import { assertRestoreInitialBudgetIntentCompatible } from '../services/api/src/first-budget-intent.js';
import { verifyHeldArchivePairFiles,type HeldArchivePair } from './canonical-archive-source.js';
import { verifyCanonicalRestoreStage } from './canonical-restore-stage.js';
import { assertCompletedWorkspacesClear } from './canonical-archive-workspace.js';
import { closeRotationHandles,fdPath,listBoundedNames,metadata,openMaintenanceParents,privateDirectory,sameFile,verifyRotationScope,type PrivateDirectory } from './maintenance-rotation-files.js';
import { assertDistinctRootTrees,captureFixedRestoreRoots,directoryIdentity,openFixedRestoreRoots,restoreKinds,restoreOperationNames,
  type RestoreRootAnchors,type RestoreRootTrees,type RestorePreservedRoots,type RestoreStagedRoots } from './restore-physical-roots.js';
import { assertRestoreTree,type RestoreTree,type TreeEntry } from './restore-tree-witness.js';

const unavailable=()=>Error('Private complete restore image did not match the physical install plan. Preserve current data and encrypted copies.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const stagedNames={actual:'staged-actual',appState:'staged-app',legacy:'staged-legacy'} as const;
const appManaged=new Set(['budgets','.legacy-state-owner.json']);
function unlisted(tree:RestoreTree,managed:ReadonlySet<string>):RestoreTree{
  return new Map([...tree].filter(([name])=>name!==''&&!managed.has(name.split('/')[0]!)));
}
function treeSize(tree:RestoreTree):bigint{return [...tree.values()].reduce((total,entry)=>total+entry.size,0n);}
function mergeExpected(canonical:RestoreTree,prior:RestoreTree):RestoreTree{
  const result=new Map(canonical);
  for(const [name,entry] of prior){if(result.has(name))throw unavailable();result.set(name,entry);}
  return result;
}
async function overlayUnlisted(source:PrivateDirectory,scratch:PrivateDirectory,name:string,prior:RestoreTree):Promise<void>{
  const target=join(scratch.canonical,name);
  for(const [relative] of prior){
    if(relative.includes('/'))continue;
    const destination=join(target,relative);
    if(await metadata(destination))throw unavailable();
    await cp(join(source.canonical,relative),destination,{recursive:true,errorOnExist:true,force:false,verbatimSymlinks:true});
  }
}
function assertUnlistedModes(prior:RestoreTree,observed:RestoreTree):void{
  for(const [name,entry] of prior){
    const checked=observed.get(name);
    if(!checked||checked.stat.mode!==entry.stat.mode||checked.stat.uid!==entry.stat.uid||checked.stat.gid!==entry.stat.gid)throw unavailable();
  }
}
function assertScratchDistinct(scratch:PrivateDirectory,trees:RestoreRootTrees):void{
  for(const kind of restoreKinds){
    if([...trees[kind].values()].some(entry=>entry.stat.dev===scratch.info.dev&&entry.stat.ino===scratch.info.ino))throw unavailable();
  }
}
async function assertRetainedStageContents(scratch:PrivateDirectory):Promise<void>{
  const names=(await listBoundedNames(scratch,16)).sort();
  if(!equal(names,Object.values(stagedNames).sort()))throw unavailable();
}
async function openStagedRoots(scratch:PrivateDirectory,handles:FileHandle[]):Promise<RestoreRootAnchors>{
  const open=(kind:keyof typeof stagedNames)=>privateDirectory(join(fdPath(scratch.handle),stagedNames[kind]),join(scratch.canonical,stagedNames[kind]),handles);
  return {actual:await open('actual'),appState:await open('appState'),legacy:await open('legacy')};
}
async function openScope(root:string,lease:unknown,operationId:string,scratch:PrivateDirectory,handles:FileHandle[]){
  const parents=await openMaintenanceParents(root,lease,handles);
  const names=restoreOperationNames(operationId);
  if(dirname(scratch.canonical)!==parents.hardened.canonical||basename(scratch.canonical)!==names.stage||
    scratch.info.dev!==parents.hardened.info.dev||await metadata(join(fdPath(parents.hardened.handle),names.preserved)))throw unavailable();
  const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
  await assertCompletedWorkspacesClear(parents,backups,scratch);
  const live=await openFixedRestoreRoots(parents.hardened,handles);
  const check=async()=>{
    await assertCompletedWorkspacesClear(parents,backups,scratch);
    if(await metadata(join(fdPath(parents.hardened.handle),names.preserved)))throw unavailable();
    await verifyRotationScope(root,lease,parents,[backups,scratch,...restoreKinds.map(kind=>live[kind])]);
  };
  await check();
  return {parents,live,check};
}
/** Physical stage transform ONLY, no owner/consent/installer authority.
 * Caller owns the deterministic authenticated scratch under the exact lease.
 * Unrelated app-state files remain in the private image. The SDK legacy
 * root is selected-manifest-only; every prior root remains physically intact. */
export async function buildPhysicalRestoreStage(root:string,lease:unknown,operationId:string,scratch:PrivateDirectory,
  extracted:ExtractedBackupBundle,manifestHash:string,expectedPreserved:RestorePreservedRoots):Promise<RestoreStagedRoots>{
  const handles:FileHandle[]=[];
  try{
    const {parents,live,check}=await openScope(root,lease,operationId,scratch,handles);
    const before=await captureFixedRestoreRoots(live,parents.hardened.info.dev);
    if(!equal(before.witness,expectedPreserved))throw unavailable();
    await assertRestoreInitialBudgetIntentCompatible(live.appState.canonical);
    assertScratchDistinct(scratch,before.trees);
    const appUnknown=unlisted(before.trees.appState,appManaged);
    await verifyCanonicalRestoreStage(root,lease,scratch,extracted,true,manifestHash,operationId);
    await check();
    const staged=await openStagedRoots(scratch,handles);
    const canonical=await captureFixedRestoreRoots(staged,scratch.info.dev);
    const space=await statfs(fdPath(scratch.handle),{bigint:true});
    const reserve=treeSize(appUnknown)+65_536n*BigInt(appUnknown.size)+16n*1024n*1024n;
    if(space.bavail*space.bsize<reserve)throw unavailable();
    await overlayUnlisted(live.appState,scratch,stagedNames.appState,appUnknown);
    const after=await captureFixedRestoreRoots(staged,scratch.info.dev);
    assertRestoreTree(canonical.trees.actual,after.trees.actual,true);
    assertRestoreTree(mergeExpected(canonical.trees.appState,appUnknown),after.trees.appState,false);
    assertRestoreTree(canonical.trees.legacy,after.trees.legacy,true);
    assertPristineRestoreSdkCache(after.trees.legacy);
    assertUnlistedModes(appUnknown,after.trees.appState);
    const original=await captureFixedRestoreRoots(live,parents.hardened.info.dev);
    if(!equal(original.witness,expectedPreserved))throw unavailable();
    assertDistinctRootTrees(original.trees,scratch.info.dev,after.trees);
    assertScratchDistinct(scratch,after.trees);
    await check();
    return Object.freeze({...after.witness,rootIdentity:directoryIdentity(scratch.info)});
  }finally{await closeRotationHandles(handles);}
}
/** Re-read the same private physical witness while the original roots and
 * exact deterministic scratch remain anchored. No path is switched. */
export async function recheckPhysicalRestoreStage(root:string,lease:unknown,operationId:string,scratch:PrivateDirectory,
  expectedPreserved:RestorePreservedRoots,expectedStage:RestoreStagedRoots):Promise<void>{
  const handles:FileHandle[]=[];
  try{
    const {parents,live,check}=await openScope(root,lease,operationId,scratch,handles);
    if(!equal(directoryIdentity(scratch.info),expectedStage.rootIdentity))throw unavailable();
    await assertRetainedStageContents(scratch);
    const staged=await openStagedRoots(scratch,handles);
    const original=await captureFixedRestoreRoots(live,parents.hardened.info.dev);
    const observed=await captureFixedRestoreRoots(staged,scratch.info.dev);
    assertPristineRestoreSdkCache(observed.trees.legacy);
    await assertRestoreInitialBudgetIntentCompatible(live.appState.canonical);
    await assertRestoreInitialBudgetIntentCompatible(staged.appState.canonical);
    if(!equal(original.witness,expectedPreserved)||!equal({...observed.witness,rootIdentity:directoryIdentity(scratch.info)},expectedStage))throw unavailable();
    assertDistinctRootTrees(original.trees,scratch.info.dev,observed.trees);
    assertScratchDistinct(scratch,original.trees);assertScratchDistinct(scratch,observed.trees);
    await assertRetainedStageContents(scratch);
    await check();
  }finally{await closeRotationHandles(handles);}
}

async function syncTreeEntry(anchor:PrivateDirectory,relative:string,entry:TreeEntry):Promise<void>{
  const path=join(anchor.canonical,relative);
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|(entry.type==='directory'?constants.O_DIRECTORY:constants.O_NONBLOCK));
  try{
    if(!sameFile(entry.stat,await file.stat({bigint:true}))||await realpath(fdPath(file))!==path)throw unavailable();
    await file.sync();
    if(!sameFile(entry.stat,await file.stat({bigint:true}))||!sameFile(entry.stat,await lstat(path,{bigint:true})))throw unavailable();
  }finally{await file.close();}
}

/** Flush every exact staged regular file/directory and its parent. The
 * unchanged physical witness is rechecked afterward by the actual issuer. */
export async function syncPhysicalRestoreStage(root:string,lease:unknown,operationId:string,scratch:PrivateDirectory,
  expectedPreserved:RestorePreservedRoots,expectedStage:RestoreStagedRoots):Promise<void>{
  const handles:FileHandle[]=[];
  try{
    const {parents,check}=await openScope(root,lease,operationId,scratch,handles);
    await assertRetainedStageContents(scratch);
    const staged=await openStagedRoots(scratch,handles);
    const observed=await captureFixedRestoreRoots(staged,scratch.info.dev);
    assertPristineRestoreSdkCache(observed.trees.legacy);
    if(!equal({...observed.witness,rootIdentity:directoryIdentity(scratch.info)},expectedStage))throw unavailable();
    for(const kind of restoreKinds){
      const tree=observed.trees[kind],anchor=staged[kind];
      const ordered=[...tree].sort(([a],[b])=>(b?b.split('/').length:0)-(a?a.split('/').length:0));
      for(const [relative,entry] of ordered)await syncTreeEntry(anchor,relative,entry);
    }
    await scratch.handle.sync();await parents.hardened.handle.sync();
    await check();
    await recheckPhysicalRestoreStage(root,lease,operationId,scratch,expectedPreserved,expectedStage);
  }finally{await closeRotationHandles(handles);}
}

export interface PhysicalStageWitness{readonly preserved:RestorePreservedRoots;readonly stage:RestoreStagedRoots}
/** Last physical tree readback after all pair/owner awaits, with the original
 * two archive descriptor sets still held for the final metadata check. */
export async function verifyPhysicalStageAndHeldPairFiles(root:string,lease:unknown,operationId:string,scratch:PrivateDirectory,
  witness:PhysicalStageWitness,pair:HeldArchivePair):Promise<void>{
  await recheckPhysicalRestoreStage(root,lease,operationId,scratch,witness.preserved,witness.stage);
  await verifyHeldArchivePairFiles(pair);
}
