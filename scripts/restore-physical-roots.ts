import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { assertHardenedDataDirectory } from './actual-runtime-provenance.js';
import { assertCompletedWorkspacesClear } from './canonical-archive-workspace.js';
import { closeRotationHandles,fdPath,listBoundedNames,metadata,openMaintenanceParents,privateDirectory,verifyRotationScope,type PrivateDirectory } from './maintenance-rotation-files.js';
import { captureRestoreRoot,type RestoreTree } from './restore-tree-witness.js';

const unavailable=()=>Error('Exact current restore roots could not be established. Preserve all existing data and copies.');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export const restoreRootNames={actual:'actual-server-data',appState:'app-state',legacy:'actual-api'} as const;
export type RestoreRootKind=keyof typeof restoreRootNames;
export interface RestoreRootIdentity{readonly dev:string;readonly ino:string;readonly uid:string;readonly gid:string;readonly mode:string}
export interface RestorePhysicalTree{readonly identity:RestoreRootIdentity;readonly treeHash:string;readonly contentHash:string}
export type RestorePreservedRoots=Readonly<Record<RestoreRootKind,RestorePhysicalTree>>;
export type RestoreStagedRoots=RestorePreservedRoots&{readonly rootIdentity:RestoreRootIdentity};
export type RestoreRootTrees=Readonly<Record<RestoreRootKind,RestoreTree>>;
export type RestoreRootAnchors=Readonly<Record<RestoreRootKind,PrivateDirectory>>;
export const restoreKinds=Object.freeze(['actual','appState','legacy'] as const);
export function directoryIdentity(info:BigIntStats):RestoreRootIdentity{
  return Object.freeze({dev:String(info.dev),ino:String(info.ino),uid:String(info.uid),gid:String(info.gid),mode:String(info.mode)});
}
const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function physicalTreeWitness(tree:RestoreTree):RestorePhysicalTree{
  const root=tree.get('');
  if(!root||root.type!=='directory'||root.stat.mode!==0o40700n)throw unavailable();
  const ordered=[...tree].sort(([a],[b])=>a<b?-1:a>b?1:0);
  const content=ordered.map(([path,entry])=>[path,entry.type,String(entry.stat.mode),String(entry.stat.uid),String(entry.stat.gid),String(entry.size),entry.digest??null]);
  const physical=ordered.map(([path,entry],index)=>[content[index],path,entry.stat.dev.toString(),entry.stat.ino.toString(),entry.stat.nlink.toString(),
    entry.stat.size.toString(),entry.stat.mtimeNs.toString(),entry.stat.ctimeNs.toString()]);
  return Object.freeze({identity:directoryIdentity(root.stat),treeHash:sha(physical),contentHash:sha(content)});
}
export function assertDistinctRootTrees(trees:RestoreRootTrees,dev:bigint,other?:RestoreRootTrees):void{
  const identities=new Set<string>();
  for(const set of other?[trees,other]:[trees])for(const kind of restoreKinds){
    for(const entry of set[kind].values()){
      const identity=entry.stat.dev+':'+entry.stat.ino;
      if(entry.stat.dev!==dev||identities.has(identity))throw unavailable();
      identities.add(identity);
    }
  }
}
export async function openFixedRestoreRoots(hardened:PrivateDirectory,handles:FileHandle[]):Promise<RestoreRootAnchors>{
  const open=(kind:RestoreRootKind)=>privateDirectory(join(fdPath(hardened.handle),restoreRootNames[kind]),join(hardened.canonical,restoreRootNames[kind]),handles);
  const anchors={actual:await open('actual'),appState:await open('appState'),legacy:await open('legacy')};
  if(restoreKinds.some(kind=>anchors[kind].info.dev!==hardened.info.dev||anchors[kind].info.mode!==0o40700n)||
    new Set(restoreKinds.map(kind=>anchors[kind].info.ino)).size!==3)throw unavailable();
  return anchors;
}
export async function captureFixedRestoreRoots(anchors:RestoreRootAnchors,dev:bigint):Promise<{trees:RestoreRootTrees;witness:RestorePreservedRoots}>{
  const trees={actual:await captureRestoreRoot(anchors.actual),appState:await captureRestoreRoot(anchors.appState),legacy:await captureRestoreRoot(anchors.legacy)};
  assertDistinctRootTrees(trees,dev);
  const witness=Object.freeze({actual:physicalTreeWitness(trees.actual),appState:physicalTreeWitness(trees.appState),legacy:physicalTreeWitness(trees.legacy)});
  return {trees,witness};
}
export function restoreOperationNames(operationId:string){
  if(!uuid.test(operationId))throw unavailable();
  return {stage:'.full-restore-review-'+operationId,preserved:'.full-restore-preserved-'+operationId};
}
async function assertNoRestoreTargets(hardened:PrivateDirectory,operationId:string):Promise<void>{
  const names=restoreOperationNames(operationId);
  if(await metadata(join(fdPath(hardened.handle),names.stage))||await metadata(join(fdPath(hardened.handle),names.preserved))||
    (await listBoundedNames(hardened,256)).some(name=>name.startsWith('.full-restore-preserved-')))throw unavailable();
}
/** Read-only fixed-location observation. This is not an owner, restore
 * plan or installer authority; actual production wrapper checks those. */
export async function observeFixedRestoreRoots(root:string,lease:unknown,operationId:string):Promise<RestorePreservedRoots>{
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles);
    const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
    await assertCompletedWorkspacesClear(parents,backups);
    await assertNoRestoreTargets(parents.hardened,operationId);
    const anchors=await openFixedRestoreRoots(parents.hardened,handles);
    await assertHardenedDataDirectory(anchors.actual.canonical,false);
    const observed=await captureFixedRestoreRoots(anchors,parents.hardened.info.dev);
    await assertNoRestoreTargets(parents.hardened,operationId);
    await assertCompletedWorkspacesClear(parents,backups);
    await verifyRotationScope(root,lease,parents,[backups,...restoreKinds.map(kind=>anchors[kind])]);
    return observed.witness;
  }finally{await closeRotationHandles(handles);}
}
