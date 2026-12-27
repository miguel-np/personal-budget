import {priorRestoreHistoryDigest} from './approved-restore-history-readback.js';
import {createHash,randomUUID} from 'node:crypto';
import {ChildProcess} from 'node:child_process';
import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {assertApprovedRuntimeOwnerLease} from './actual-runtime-lock.mjs';
import {assertApprovedRestoreOperationAuthority} from './approved-restore-review.js';
import {readApprovedInstalledRestoreTranscript} from './approved-restore-journal.js';
import {assertApprovedRestoreInventoryGrant,type InventoryMarkerScope} from './approved-restore-inventory-marker.js';
import {closeRotationHandles,fdPath,openMaintenanceParents,openPrivateFile,privateDirectory,readPrivateBytes,verifyRotationScope} from './maintenance-rotation-files.js';
import {directoryIdentity} from './restore-physical-roots.js';
import {parseRestoredOwnedChildGrant,restoredJournalNames,type RestoredOwnedChildGrant} from './maintenance-restored-api-provenance.mjs';
import type {PrivateCacheMarkerEvidence} from './approved-restore-cache-enrollment.js';
import type {RestoreSelection} from './approved-restore-readiness.js';
export type RestoreApiPrebindScope=[...InventoryMarkerScope,markerProof:unknown];
declare const brand:unique symbol;
export interface ApprovedRestoreApiPrebind{readonly [brand]:true}
const unavailable=()=>Error('Exact restored API prebind unavailable; preserve all roots and keep both gates fenced.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const digest=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const key=(id:string)=>digest('personal-budget:actual:'+id);
interface View{readonly ownerBootId:string;readonly operationId:string;readonly previousApiBootId:string;readonly freshApiBootId:string;readonly previousContextKey:string;readonly previousMovementContext:string;readonly inventoryDigest:string;readonly selection:RestoreSelection;readonly ports:{readonly api:3000;readonly frontend:4173;readonly private:number}}
interface Binding{readonly scope:RestoreApiPrebindScope;readonly view:View;readonly grantData:Awaited<ReturnType<typeof assertApprovedRestoreInventoryGrant>>;readonly owner:Awaited<ReturnType<typeof assertApprovedRuntimeOwnerLease>>;consumed:boolean;boundChild?:ChildProcess;grantExpires?:number}
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function exact(a:RestoreApiPrebindScope,b:RestoreApiPrebindScope){return a.length===b.length&&a.every((value,i)=>value===b[i]);}
async function snapshot(scope:RestoreApiPrebindScope){
  const [root,lease,permit]=scope,authority=await assertApprovedRestoreOperationAuthority(root,lease,permit),grant=await assertApprovedRestoreInventoryGrant(...scope),owner=await assertApprovedRuntimeOwnerLease(root,lease,authority.reservation.ownerBootId);
  if(grant.record.operationId!==authority.reservation.operationId||grant.record.ownerBootId!==owner.ownerBootId||grant.record.previousApiBootId!==authority.reservation.apiBootId||grant.record.previousContextKey!==authority.reservation.contextKey||grant.record.previousMovementContext!==authority.reservation.expectedMovementContext||grant.record.imageId!==owner.imageId||grant.record.platform!==owner.platform)throw unavailable();
  return {grant,owner};
}
export async function prepareApprovedRestoreApiPrebind(...scope:RestoreApiPrebindScope):Promise<ApprovedRestoreApiPrebind>{
  const marker=scope.at(-1);if(!marker||typeof marker!=='object'||attempted.has(marker))throw unavailable();attempted.add(marker);
  const {grant,owner}=await snapshot(scope),record=grant.record,selection=grant.inventory.some(row=>key(row.fileId)===record.previousContextKey)?Object.freeze({kind:'require-previous' as const,key:record.previousContextKey}):Object.freeze({kind:'selection-required' as const});
  if((selection.kind==='require-previous')!==(record.previousBudget==='present'))throw unavailable();
  const view=Object.freeze({ownerBootId:record.ownerBootId,operationId:record.operationId,previousApiBootId:record.previousApiBootId,freshApiBootId:randomUUID(),previousContextKey:record.previousContextKey,previousMovementContext:record.previousMovementContext,inventoryDigest:grant.inventoryHash,selection,ports:Object.freeze({...owner.ports})}) satisfies View;
  const proof=Object.freeze(Object.create(null)) as ApprovedRestoreApiPrebind;bindings.set(proof,{scope:[...scope],view,grantData:grant,owner,consumed:false});return proof;
}
function binding(scope:RestoreApiPrebindScope,proof:unknown){const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;if(!b||b.consumed||!exact(scope,b.scope))throw unavailable();return b;}
export async function assertApprovedRestoreApiPrebind(...args:[...RestoreApiPrebindScope,proof:unknown]):Promise<View>{
  const scope=args.slice(0,-1) as RestoreApiPrebindScope,proof=args.at(-1),b=binding(scope,proof);
  try{const current=await snapshot(scope);if(current.owner!==b.owner||!equal(current.grant,b.grantData)||binding(scope,proof)!==b)throw unavailable();return b.view;}catch(error){bindings.delete(proof as object);throw error;}
}
async function fileEvidence(parent:Awaited<ReturnType<typeof privateDirectory>>,name:string,handles:FileHandle[]):Promise<PrivateCacheMarkerEvidence>{
  const file=await openPrivateFile(join(fdPath(parent.handle),name),128n*1024n,handles),bytes=await readPrivateBytes(file),info=file.info;return Object.freeze({name,identity:Object.freeze({...directoryIdentity(info),nlink:String(info.nlink),size:String(info.size),mtimeNs:String(info.mtimeNs),ctimeNs:String(info.ctimeNs)}),digest:digest(bytes)});
}
async function readGrantFiles(scope:RestoreApiPrebindScope,b:Binding,handles:FileHandle[]){
  const [root,lease,permit,journal,safety,stage,preserved,completion]=scope,parents=await openMaintenanceParents(root,lease,handles),journalDir=await privateDirectory(join(fdPath(parents.hardened.handle),'.full-restore-journal'),join(parents.hardened.canonical,'.full-restore-journal'),handles);
  const transcript=await readApprovedInstalledRestoreTranscript(root,lease,permit,journal,safety,stage,preserved,completion);
  if(transcript.installedRecordHash!==b.grantData.record.installedRecordHash||transcript.transcriptHash!==b.grantData.record.transcriptHash)throw unavailable();
  const journalRecords=[];for(const name of restoredJournalNames)journalRecords.push(await fileEvidence(journalDir,name,handles));
  const op=b.view.operationId,markerNames=['intent','actual-started','inventory-observed'].map(p=>'.full-restore-preserved-startup-'+op+'.'+p+'.json').concat(['intent','created'].map(p=>'.full-restore-preserved-cache-'+op+'.'+p+'.json'));
  const markers=[];for(const name of markerNames)markers.push(await fileEvidence(parents.hardened,name,handles));
  const historyDigest=await priorRestoreHistoryDigest(parents.hardened.canonical,op,{root,lease});
  const lock=await fileEvidence(parents.hardened,'.runtime-operation.lock',handles);await verifyRotationScope(root,lease,parents,[journalDir]);return {journalRecords,markers,lock,historyDigest};
}
function activeChild(child:unknown):child is ChildProcess{
  return child instanceof ChildProcess&&Number.isSafeInteger(child.pid)&&(child.pid??0)>0&&child.connected&&child.exitCode===null&&child.signalCode===null;
}
/** The prebind proof is a same-live-lease historical topology witness, not a
 * startup grant. Only after all exact file/current topology readback, mint the
 * distinct bounded one-use grant to this inert child. The child independently
 * verifies current server inventory before download.
 * Called only by fixed parent spawn controller before its private listener
 * binds. This one-use grant is child/ppid bound and contains no credentials. */
export async function consumeApprovedRestoreApiPrebind(...args:[...RestoreApiPrebindScope,proof:unknown,child:ChildProcess]):Promise<{readonly view:View;readonly grant:RestoredOwnedChildGrant}>{
  const scope=args.slice(0,-2) as RestoreApiPrebindScope,proof=args.at(-2),child=args.at(-1) as ChildProcess,b=binding(scope,proof);
  if(!activeChild(child))throw unavailable();
  // Reserve synchronously before any await. A rejected or ambiguous consume
  // cannot be retried, and a second concurrent child cannot reuse this boot.
  b.consumed=true;const handles:FileHandle[]=[];
  try{const before=await snapshot(scope);if(before.owner!==b.owner||!equal(before.grant,b.grantData))throw unavailable();
    const files=await readGrantFiles(scope,b,handles),record=b.grantData.record;
    const current=await snapshot(scope);if(current.owner!==b.owner||!equal(current.grant,b.grantData)||bindings.get(proof as object)!==b||!activeChild(child))throw unavailable();
    const grant=parseRestoredOwnedChildGrant({version:1,kind:'restored-sdk-startup',ownerBootId:b.view.ownerBootId,operationId:b.view.operationId,previousApiBootId:b.view.previousApiBootId,freshApiBootId:b.view.freshApiBootId,previousContextKey:b.view.previousContextKey,previousMovementContext:b.view.previousMovementContext,childPid:child.pid,parentPid:process.pid,installedRecordHash:record.installedRecordHash,enrollmentRecordHash:record.enrollmentCreatedHash,imageId:record.imageId,platform:record.platform,cacheIdentity:record.cacheIdentity,inventoryDigest:b.view.inventoryDigest,inventory:b.grantData.inventory,probeDirectory:b.grantData.probeDirectory,...files});
    try{await closeRotationHandles(handles);}finally{handles.length=0;}
    if(await assertApprovedRuntimeOwnerLease(scope[0],scope[1],b.view.ownerBootId)!==b.owner||bindings.get(proof as object)!==b||!activeChild(child))throw unavailable();
    b.boundChild=child;b.grantExpires=performance.now()+120_000;return Object.freeze({view:b.view,grant});
  }finally{await closeRotationHandles(handles);}
}

/** Read-only handoff witness; requires the exact successfully granted real
 * child, not merely an attempted consume or a structural child object. */
export function assertApprovedRestoreApiPrebindConsumed(scope:RestoreApiPrebindScope,proof:unknown,child:unknown):void{
  const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;
  if(!b||!b.consumed||!exact(scope,b.scope)||b.boundChild!==child||b.grantExpires===undefined||!(performance.now()<b.grantExpires)||!activeChild(child))throw unavailable();
}
