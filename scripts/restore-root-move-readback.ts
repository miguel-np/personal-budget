import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalApprovedRestoreInstallPlan,canonicalApprovedRestoreSwitchProgress,restoreMoveOrder,
  type RestoreMoveIntentEvidence,type RestoreSwitchProgress } from './approved-restore-journal-record.js';
import { closeRotationHandles,fdPath,listBoundedNames,metadata,openMaintenanceParents,privateDirectory,verifyRotationScope,type MaintenanceParents,type PrivateDirectory } from './maintenance-rotation-files.js';
import { directoryIdentity,physicalTreeWitness,restoreKinds,restoreOperationNames,restoreRootNames,type RestorePhysicalTree,
  type RestoreRootIdentity,type RestoreRootKind,type RestorePreservedRoots,type RestoreStagedRoots } from './restore-physical-roots.js';
import { verifyHeldArchivePairFiles,type HeldArchivePair } from './canonical-archive-source.js';
import { assertPristineRestoreSdkCache } from './restore-sdk-cache-policy.js';
import { captureRestoreRoot,type RestoreTree } from './restore-tree-witness.js';

const unavailable=()=>Error('Exact restore movement state cannot be established. Preserve all roots, archives and journal; do not retry.');
const stagedNames={actual:'staged-actual',appState:'staged-app',legacy:'staged-legacy'} as const;
const unresolved=['.full-restore-review-','.personal-budget-restore-stage-','.backup-stage-','.backup-work-','.full-restore-preserved-','.full-restore-journal'];
type Location='live'|'staged'|'preserved';
const locations:readonly Location[]=['live','staged','preserved'];
type RestoreMoveAction=RestoreMoveIntentEvidence['action'];
type RestoreMoveReadbackProgress=RestoreSwitchProgress;
interface CompletePlan{readonly preserved:RestorePreservedRoots;readonly stage:RestoreStagedRoots}
type RootLayout=Record<RestoreRootKind,Record<Location,RestorePhysicalTree|null>>;
interface Match{readonly tree:RestorePhysicalTree;readonly identityContentOnly?:true}
type ExpectedLayout=Record<RestoreRootKind,Record<Location,Match|null>>;
const order=restoreMoveOrder;
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function sameIdentity(a:RestoreRootIdentity,b:RestoreRootIdentity):boolean{
  return a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode;
}
function sameTree(a:RestorePhysicalTree,b:RestorePhysicalTree,contentOnly=false):boolean{
  return sameIdentity(a.identity,b.identity)&&a.contentHash===b.contentHash&&(contentOnly||a.treeHash===b.treeHash);
}
const isUnresolved=(name:string)=>unresolved.some(prefix=>name.startsWith(prefix));
function expectedNames(container:PrivateDirectory,allowed:readonly string[],observed:readonly string[]):void{
  if(observed.some(name=>!allowed.includes(name))||container.info.mode!==0o40700n)throw unavailable();
}
async function assertWorkspace(parents:MaintenanceParents,backups:PrivateDirectory,stage:PrivateDirectory,preserved:PrivateDirectory,operationId:string):Promise<void>{
  const names=restoreOperationNames(operationId);
  const known=new Set([names.stage,names.preserved,'.full-restore-journal']);
  if((await listBoundedNames(parents.hardened,256)).some(name=>isUnresolved(name)&&!known.has(name))||
    (await listBoundedNames(backups,10_000)).some(isUnresolved))throw unavailable();
  expectedNames(stage,Object.values(stagedNames),await listBoundedNames(stage,16));
  expectedNames(preserved,Object.values(restoreRootNames),await listBoundedNames(preserved,16));
}
interface LocatedRoot{readonly anchor:PrivateDirectory;readonly tree:RestoreTree;readonly witness:RestorePhysicalTree}
async function observeRoot(parent:PrivateDirectory,name:string,handles:FileHandle[]):Promise<LocatedRoot|null>{
  const path=join(fdPath(parent.handle),name),info=await metadata(path);
  if(!info)return null;
  const anchor=await privateDirectory(path,join(parent.canonical,name),handles);
  if(anchor.info.dev!==parent.info.dev)throw unavailable();
  const tree=await captureRestoreRoot(anchor);
  return {anchor,tree,witness:physicalTreeWitness(tree)};
}
function assertDistinct(parentAnchors:readonly PrivateDirectory[],backups:PrivateDirectory,observed:readonly LocatedRoot[],dev:bigint):void{
  const seen=new Set<string>();
  function add(stat:{readonly dev:bigint;readonly ino:bigint},sameDevice=true){
    const id=stat.dev+':'+stat.ino;
    if((sameDevice&&stat.dev!==dev)||seen.has(id))throw unavailable();
    seen.add(id);
  }
  for(const anchor of parentAnchors)add(anchor.info);
  add(backups.info,false);
  for(const root of observed)for(const entry of root.tree.values())add(entry.stat);
}
function verifyReplacementCache(kind:RestoreRootKind,found:LocatedRoot,plan:CompletePlan):void{
  // The old whole legacy/cache root remains preserved; only the distinct
  // replacement root may ever become the active SDK cache.
  if(kind==='legacy'&&sameIdentity(found.witness.identity,plan.stage.legacy.identity))assertPristineRestoreSdkCache(found.tree);
}
async function observeLayout(root:string,lease:unknown,operationId:string,plan:CompletePlan,progress:RestoreMoveReadbackProgress):Promise<RootLayout>{
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),names=restoreOperationNames(operationId);
    const open=(name:string)=>privateDirectory(join(fdPath(parents.hardened.handle),name),join(parents.hardened.canonical,name),handles);
    const backups=await open('backups'),stage=await open(names.stage),preserved=await open(names.preserved);
    if(!sameIdentity(directoryIdentity(parents.hardened.info),progress.hardenedRootIdentity)||
      !sameIdentity(directoryIdentity(stage.info),plan.stage.rootIdentity)||
      !sameIdentity(directoryIdentity(preserved.info),progress.preservedRootIdentity))throw unavailable();
    await assertWorkspace(parents,backups,stage,preserved,operationId);
    const parentFor={live:parents.hardened,staged:stage,preserved};
    const observed:LocatedRoot[]=[],absent:{parent:PrivateDirectory;name:string}[]=[];
    const layout={} as RootLayout;
    for(const kind of restoreKinds){
      const row={} as RootLayout[RestoreRootKind];
      for(const location of locations){
        const parent=parentFor[location],name=location==='staged'?stagedNames[kind]:restoreRootNames[kind];
        const found=await observeRoot(parent,name,handles);
        if(found){verifyReplacementCache(kind,found,plan);observed.push(found);}else absent.push({parent,name});
        row[location]=found?.witness??null;
      }
      layout[kind]=row;
    }
    const parentAnchors=[parents.hardened,stage,preserved];
    assertDistinct(parentAnchors,backups,observed,parents.hardened.info.dev);
    await assertWorkspace(parents,backups,stage,preserved,operationId);
    for(const entry of absent)if(await metadata(join(fdPath(entry.parent.handle),entry.name)))throw unavailable();
    await verifyRotationScope(root,lease,parents,[backups,stage,preserved,...observed.map(item=>item.anchor)]);
    return layout;
  }finally{await closeRotationHandles(handles);}
}
function initialLayout(plan:CompletePlan):ExpectedLayout{
  return {
    actual:{live:{tree:plan.preserved.actual},staged:{tree:plan.stage.actual},preserved:null},
    appState:{live:{tree:plan.preserved.appState},staged:{tree:plan.stage.appState},preserved:null},
    legacy:{live:{tree:plan.preserved.legacy},staged:{tree:plan.stage.legacy},preserved:null},
  };
}
function movementLocations(action:RestoreMoveAction):readonly [Location,Location]{return action==='preserve'?['live','preserved']:['staged','live'];}
function applyMovement(layout:ExpectedLayout,move:RestoreMoveReadbackProgress['moves'][number],result:Match):void{
  const [source,target]=movementLocations(move.action),row=layout[move.root];
  if(!row[source]||!sameTree(row[source].tree,move.source)||row[target]!==null)throw unavailable();
  row[source]=null;row[target]=result;
}
function matches(layout:RootLayout,expected:ExpectedLayout):boolean{
  return restoreKinds.every(kind=>locations.every(location=>{
    const value=layout[kind][location],want=expected[kind][location];
    return value===null||want===null?value===null&&want===null:sameTree(value,want.tree,want.identityContentOnly);
  }));
}
function expectedProgress(plan:CompletePlan,progress:RestoreMoveReadbackProgress){
  const expected=initialLayout(plan);
  let pending:RestoreMoveReadbackProgress['moves'][number]|undefined;
  for(const move of progress.moves){
    // Strict canonical grammar already verifies order, immutable planned
    // source, parent anchor identities, and completed result shape.
    if(move.result===null)pending=move;
    else applyMovement(expected,move,{tree:move.result.destination});
  }
  return {expected,pending};
}
export interface RestoreMoveReadback{
  readonly state:'exact_recorded'|'pending_before'|'pending_after_unverified';
  readonly next:{readonly action:RestoreMoveAction;readonly root:RestoreRootKind}|null;
}
/** Read-only, fixed-location observations. The journal must be independently
 * authenticated by its caller. A rename changes root ctime; an unrecorded
 * destination matching inode and content is still unverified, never a
 * durability/result proof or a permission to retry, switch or start Actual. */
export async function inspectRestoreMoveProgress(root:string,lease:unknown,operationId:string,input:unknown,progressInput:unknown):Promise<RestoreMoveReadback>{
  const parsed=canonicalApprovedRestoreInstallPlan(input);
  if(!parsed.stage)throw unavailable();
  const plan:CompletePlan={preserved:parsed.preserved,stage:parsed.stage};
  const progress=canonicalApprovedRestoreSwitchProgress(parsed,progressInput);
  const {expected,pending}=expectedProgress(plan,progress);
  const layout=await observeLayout(root,lease,operationId,plan,progress);
  // A second observation detects drift between the independent tree scans;
  // this is not a cross-process compare-and-swap or a live mover.
  if(!equal(layout,await observeLayout(root,lease,operationId,plan,progress)))throw unavailable();
  if(matches(layout,expected))return {state:pending?'pending_before':'exact_recorded',next:pending?null:order[progress.moves.length]??null};
  if(pending){
    applyMovement(expected,pending,{tree:pending.source,identityContentOnly:true});
    if(matches(layout,expected))return {state:'pending_after_unverified',next:null};
  }
  throw unavailable();
}

/** Final fixed-topology observation while both original archive descriptor
 * sets remain held. Pending-after remains unverified; this is never a move,
 * durability, installed or runtime-ready proof. */
export async function verifyHeldMoveTopologyAndPairFiles(root:string,lease:unknown,operationId:string,plan:unknown,progress:unknown,pair:HeldArchivePair):Promise<RestoreMoveReadback>{
  const observed=await inspectRestoreMoveProgress(root,lease,operationId,plan,progress);
  await verifyHeldArchivePairFiles(pair);
  return observed;
}

/** The native result is separately authenticated by the actual caller. Keep
 * the exact original observed source descriptor and every descendant through
 * final pending-after topology and both held archive file checks. */
export async function verifyHeldMoveResultTopologyAndPairFiles(root:string,lease:unknown,operationId:string,plan:unknown,progress:unknown,pair:HeldArchivePair,observation:unknown):Promise<{topology:RestoreMoveReadback;destination:RestorePhysicalTree}>{
  const topology=await inspectRestoreMoveProgress(root,lease,operationId,plan,progress);
  if(topology.state!=='pending_after_unverified')throw unavailable();
  const {recheckObservedRestoreMoveAfter}=await import('./restore-root-move-observation.js');
  const destination=await recheckObservedRestoreMoveAfter(root,lease,observation,progress);
  await verifyHeldArchivePairFiles(pair);
  return {topology,destination};
}
