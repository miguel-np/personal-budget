import {createHash} from 'node:crypto';
import {lstat,mkdtemp,realpath,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createActualApiContract,inspectEmptyRestoreCache,readVerifiedRestoreInventory,type ActualRemoteBudgetRecord} from '@personal-budget/actual-adapter';
import {assertActualRuntimeLockHeld} from './actual-runtime-lock.mjs';
import {assertApprovedRestoreOperationAuthority} from './approved-restore-review.js';
import {readApprovedLocalConfig} from './actual-runtime-preflight.js';
import {assertApprovedRestoreRunningTransition,type RunningExecutionScope} from './approved-restore-running-transition.js';
import {directoryIdentity,type RestoreRootIdentity} from './restore-physical-roots.js';
import {closeRotationHandles,listBoundedNames,privateDirectory,type PrivateDirectory} from './maintenance-rotation-files.js';
import type {FileHandle} from 'node:fs/promises';

export type RestoreInventoryProbeScope=[...RunningExecutionScope,runningProof:unknown];
declare const brand:unique symbol;
export interface ApprovedRestoreInventoryProbe{readonly [brand]:true}
const unavailable=()=>Error('Restored server inventory could not be verified; keep both gates fenced.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key=(id:string)=>createHash('sha256').update('personal-budget:actual:').update(id,'utf8').digest('hex');
const proofs=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();let sessionActive=false,poisoned=false;
interface Binding{readonly scope:RestoreInventoryProbeScope;readonly scratch:PrivateDirectory;readonly handles:FileHandle[];readonly rows:readonly ActualRemoteBudgetRecord[];readonly inventoryHash:string;readonly previousBudget:'present'|'absent';readonly expires:number;readonly identity:RestoreRootIdentity}
function exact(a:RestoreInventoryProbeScope,b:RestoreInventoryProbeScope){return a.every((value,i)=>value===b[i]);}
async function running(scope:RestoreInventoryProbeScope){return assertApprovedRestoreRunningTransition(...scope as Parameters<typeof assertApprovedRestoreRunningTransition>);}
async function verifyScratch(scratch:PrivateDirectory,identity:RestoreRootIdentity){
  const now=await lstat(scratch.canonical,{bigint:true});if(!equal(directoryIdentity(now),identity)||!equal(directoryIdentity(await scratch.handle.stat({bigint:true})),identity)||await realpath(scratch.canonical)!==scratch.canonical||(await listBoundedNames(scratch,1)).length)throw unavailable();
}
/** Independent read-only authenticated SDK probe; no local/merged inventory,
 * download, sync, activation, real user host or path supplied by callers. */
export async function prepareApprovedRestoreInventoryProbe(...scope:RestoreInventoryProbeScope):Promise<ApprovedRestoreInventoryProbe>{
  const [root,lease,permit]=scope,proof=scope.at(-1);
  if(!proof||typeof proof!=='object'||attempted.has(proof)||sessionActive||poisoned)throw unavailable();attempted.add(proof);sessionActive=true;
  const handles:FileHandle[]=[];let scratch:PrivateDirectory|undefined,verified=false;
  try{
    const before=await running(scope),authority=await assertApprovedRestoreOperationAuthority(root,lease,permit),config=await readApprovedLocalConfig(root);
    if(config.values.ACTUAL_SERVER_URL!=='http://127.0.0.1:5006'||!config.values.ACTUAL_SERVER_PASSWORD)throw unavailable();
    const base=await realpath(tmpdir()),path=await mkdtemp(join(base,'pb-restored-inventory-probe-'));
    scratch=await privateDirectory(path,path,handles);const identity=directoryIdentity(scratch.info);
    if(scratch.info.mode!==0o40700n)throw unavailable();const keep=await inspectEmptyRestoreCache(path);
    const api=createActualApiContract();if(!api.shutdownWithoutBudgetSync)throw unavailable();
    let rows:readonly ActualRemoteBudgetRecord[];
    try{await api.init({serverURL:'http://127.0.0.1:5006',password:config.values.ACTUAL_SERVER_PASSWORD,dataDir:path});rows=await readVerifiedRestoreInventory(api);await keep();}
    finally{try{await api.shutdownWithoutBudgetSync();}catch{poisoned=true;throw unavailable();}}
    await keep();await verifyScratch(scratch,identity);
    if(!equal(before,await running(scope)))throw unavailable();
    const current=await assertApprovedRestoreOperationAuthority(root,lease,permit);
    if(current.reservation!==authority.reservation||current.pausedProof!==authority.pausedProof||current.selectedContinuity!==authority.selectedContinuity)throw unavailable();
    const previousBudget=rows.some(row=>key(row.fileId)===authority.reservation.contextKey)?'present':'absent';
    const receipt=Object.freeze(Object.create(null)) as ApprovedRestoreInventoryProbe;
    proofs.set(receipt,{scope:[...scope],scratch,handles,rows:Object.freeze(rows.map(row=>Object.freeze({...row}))),inventoryHash:digest(rows),previousBudget,expires:Date.now()+120_000,identity});verified=true;return receipt;
  }finally{sessionActive=false;if(!verified){await closeRotationHandles(handles);/* unknown or partial scratch deliberately retained, never silently removed */}}
}
function binding(scope:RestoreInventoryProbeScope,proof:unknown){const b=proof&&typeof proof==='object'?proofs.get(proof):undefined;if(!b||!exact(scope,b.scope)||Date.now()>=b.expires)throw unavailable();return b;}
export async function assertApprovedRestoreInventoryProbe(...args:[...RestoreInventoryProbeScope,proof:unknown]){
  const scope=args.slice(0,-1) as RestoreInventoryProbeScope,b=binding(scope,args.at(-1));
  await running(scope);await verifyScratch(b.scratch,b.identity);return Object.freeze({inventoryHash:b.inventoryHash,previousBudget:b.previousBudget});
}
/** Private full normalized rows only for same operation's next marker/grant;
 * no browser route or durable raw names. This is not child startup authority. */
export async function readApprovedRestoreInventoryProbeGrant(...args:[...RestoreInventoryProbeScope,proof:unknown]){
  const scope=args.slice(0,-1) as RestoreInventoryProbeScope,b=binding(scope,args.at(-1));
  await assertApprovedRestoreInventoryProbe(...args);return Object.freeze({inventoryHash:b.inventoryHash,previousBudget:b.previousBudget,inventory:b.rows,probeDirectory:b.scratch.canonical});
}
/** Only own positively empty probe scratch is removable, under same live lease. */
export async function releaseApprovedRestoreInventoryProbe(...args:[...RestoreInventoryProbeScope,proof:unknown]){
  const scope=args.slice(0,-1) as RestoreInventoryProbeScope,proof=args.at(-1),b=proof&&typeof proof==='object'?proofs.get(proof):undefined;
  if(!b||!exact(scope,b.scope))throw unavailable();await assertActualRuntimeLockHeld(scope[0],scope[1]);await verifyScratch(b.scratch,b.identity);proofs.delete(proof as object);
  await rmdir(b.scratch.canonical);await closeRotationHandles(b.handles);
}
/** Read-only private probe bytes after new fixed marker. Caller must first
 * prove the specialized actual running/marker scope; this alone grants no start. */
export async function readApprovedRestoreInventoryProbeGrantForMarker(...args:[...RestoreInventoryProbeScope,proof:unknown]){
  const scope=args.slice(0,-1) as RestoreInventoryProbeScope,b=binding(scope,args.at(-1));
  await assertActualRuntimeLockHeld(scope[0],scope[1]);await verifyScratch(b.scratch,b.identity);
  return Object.freeze({inventoryHash:b.inventoryHash,previousBudget:b.previousBudget,inventory:b.rows,probeDirectory:b.scratch.canonical});
}
