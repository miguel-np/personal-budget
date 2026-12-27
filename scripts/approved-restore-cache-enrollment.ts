import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from './approved-restore-api-prebind.js';
import type {RunningExecutionScope} from "./approved-restore-mounted-actual.js";
import type {StartupMarkerScope} from './approved-restore-startup-transition.js';
import {createHash} from 'node:crypto';
import type {BigIntStats} from 'node:fs';
import {mkdir,type FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import type {ActualRuntimeLockLease} from './actual-runtime-lock.mjs';
import {assertApprovedRestoreCompletedSwitch} from './approved-restore-root-move.js';
import {assertApprovedRestoreOperationAuthority} from './approved-restore-review.js';
import {inspectApprovedRestoreJournal} from './approved-restore-journal.js';
import {encodeApprovedRestoreRecord} from './approved-restore-journal-record.js';
import {captureFixedRestoreRoots,directoryIdentity,openFixedRestoreRoots,type RestorePhysicalTree,type RestoreRootIdentity,type RestoreRootAnchors} from './restore-physical-roots.js';
import {assertRestoreTree,type RestoreTree} from './restore-tree-witness.js';
import {closeRotationHandles,fdPath,listBoundedNames,metadata,openMaintenanceParents,openPrivateFile,privateDirectory,readPrivateBytes,verifyRotationScope,writeExclusivePrivateFile,type MaintenanceParents} from './maintenance-rotation-files.js';
import {assertApprovedRestoreCacheContinuation,prepareApprovedRestoreCacheContinuation,type ApprovedRestoreCacheContinuation} from './approved-restore-cache-continuation.js';

export type CacheEnrollmentScope=[root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,stageProof:unknown,preservationProof:unknown,completionProof:unknown];
export interface PrivateCacheMarkerEvidence{readonly name:string;readonly identity:RestoreRootIdentity&{readonly nlink:string;readonly size:string;readonly mtimeNs:string;readonly ctimeNs:string};readonly digest:string}
export interface CacheEnrollmentObservation{readonly intent:PrivateCacheMarkerEvidence;readonly created:PrivateCacheMarkerEvidence|null;readonly cache:RestoreRootIdentity|null;readonly legacyAfter:RestorePhysicalTree}
declare const brand:unique symbol;
export interface ApprovedRestoreCacheEnrollment{readonly [brand]:true}
const unavailable=()=>Error('Exact restored SDK cache enrollment unavailable; preserve all roots and copies.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const digest=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const cacheName='sdk-cache-v1' as const;
const markerNames=(id:string)=>{if(!uuid.test(id))throw unavailable();return {intent:'.full-restore-preserved-cache-'+id+'.intent.json',created:'.full-restore-preserved-cache-'+id+'.created.json'};};
function evidence(name:string,info:BigIntStats,bytes:Buffer):PrivateCacheMarkerEvidence{return Object.freeze({name,identity:Object.freeze({...directoryIdentity(info),nlink:String(info.nlink),size:String(info.size),mtimeNs:String(info.mtimeNs),ctimeNs:String(info.ctimeNs)}),digest:digest(bytes)});}
interface Binding{readonly scope:CacheEnrollmentScope;readonly continuation:ApprovedRestoreCacheContinuation;readonly observation:CacheEnrollmentObservation;readonly installedRecordHash:string;readonly intentBytes:Buffer;readonly createdBytes:Buffer;readonly original:Awaited<ReturnType<typeof captureFixedRestoreRoots>>}
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function scopeMatches(a:CacheEnrollmentScope,b:CacheEnrollmentScope){return a.every((value,index)=>value===b[index]);}
async function fixed(scope:CacheEnrollmentScope,handles:FileHandle[]){const [root,lease]=scope;const parents=await openMaintenanceParents(root,lease,handles),anchors=await openFixedRestoreRoots(parents.hardened,handles);return {parents,anchors};}
async function readMarker(parents:MaintenanceParents,expected:PrivateCacheMarkerEvidence,bytes:Buffer,handles:FileHandle[]){
  const file=await openPrivateFile(join(fdPath(parents.hardened.handle),expected.name),BigInt(bytes.length),handles),actual=await readPrivateBytes(file);
  if(!actual.equals(bytes)||!equal(evidence(expected.name,file.info,actual),expected))throw unavailable();
}
function verifyLegacy(before:RestoreTree,after:RestoreTree,cache:RestoreRootIdentity){
  const child=after.get(cacheName);if(!child||child.type!=='directory'||!equal(directoryIdentity(child.stat),cache)||after.size!==before.size+1)throw unavailable();
  const old= new Map(after);old.delete(cacheName);assertRestoreTree(before,old,true);
}
async function verifyFixedAfter(scope:CacheEnrollmentScope,parents:MaintenanceParents,anchors:RestoreRootAnchors,original:Binding['original'],cache:RestoreRootIdentity){
  const now=await captureFixedRestoreRoots(anchors,parents.hardened.info.dev);
  if(!equal(now.witness.actual,original.witness.actual)||!equal(now.witness.appState,original.witness.appState))throw unavailable();
  verifyLegacy(original.trees.legacy,now.trees.legacy,cache);
  await verifyRotationScope(scope[0],scope[1],parents,[anchors.actual,anchors.appState,anchors.legacy]);return now.witness.legacy;
}
async function prepare(scope:CacheEnrollmentScope,parents:MaintenanceParents,anchors:RestoreRootAnchors){
  const [root,lease,permit,journal,safety,stage,preserved,completion]=scope;
  const complete=await assertApprovedRestoreCompletedSwitch(root,lease,permit,journal,safety,stage,preserved,completion);
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit),record=await inspectApprovedRestoreJournal(root,lease,journal);
  if(record.phase!=='install-verified'||!equal(record.switchProgress?.completion,complete)||record.operationId!==authority.reservation.operationId)throw unavailable();
  const original=await captureFixedRestoreRoots(anchors,parents.hardened.info.dev);
  if(!equal(original.witness,complete.live)||original.trees.legacy.has(cacheName))throw unavailable();
  const names=markerNames(record.operationId);
  if(await metadata(join(fdPath(parents.hardened.handle),names.intent))||await metadata(join(fdPath(parents.hardened.handle),names.created)))throw unavailable();
  const continuation=await prepareApprovedRestoreCacheContinuation(...scope);
  await verifyRotationScope(root,lease,parents,[anchors.actual,anchors.appState,anchors.legacy]);
  const installedRecordHash=digest(encodeApprovedRestoreRecord(record));
  return {original,names,continuation,installedRecordHash,record};
}
/** Fixed exclusive enrollment only. No path supplied by external requests;
 * any failure retains already written markers/child and cannot replay. */
export async function prepareApprovedRestoreCacheEnrollment(...scope:CacheEnrollmentScope):Promise<ApprovedRestoreCacheEnrollment>{
  const completion=scope[7];if(!completion||typeof completion!=='object'||attempted.has(completion))throw unavailable();attempted.add(completion);
  const handles:FileHandle[]=[];
  try{
    const {parents,anchors}=await fixed(scope,handles),p=await prepare(scope,parents,anchors);
    const common={version:1,kind:'approved-restore-cache-enrollment',operationId:p.record.operationId,ownerBootId:p.record.ownerBootId,previousApiBootId:p.record.apiBootId,installedRecordHash:p.installedRecordHash,cacheName,legacyBefore:p.original.witness.legacy};
    const intentBytes=Buffer.from(JSON.stringify({...common,phase:'intent'})+'\n');
    const intent=evidence(p.names.intent,await writeExclusivePrivateFile(join(fdPath(parents.hardened.handle),p.names.intent),intentBytes),intentBytes);
    await parents.hardened.handle.sync();
    await assertApprovedRestoreCacheContinuation(...scope,p.continuation,{intent,created:null,cache:null,legacyAfter:p.original.witness.legacy});
    const path=join(fdPath(anchors.legacy.handle),cacheName);await mkdir(path,{mode:0o700});
    const child=await privateDirectory(path,join(anchors.legacy.canonical,cacheName),handles);
    if(child.info.mode!==0o40700n||child.info.dev!==anchors.legacy.info.dev||(await listBoundedNames(child,1)).length)throw unavailable();
    await child.handle.sync();await anchors.legacy.handle.sync();
    const cache=directoryIdentity(child.info),legacyAfter=await verifyFixedAfter(scope,parents,anchors,p.original,cache);
    const interim={intent,created:null,cache,legacyAfter};await assertApprovedRestoreCacheContinuation(...scope,p.continuation,interim);
    const createdBytes=Buffer.from(JSON.stringify({...common,phase:'created',intentHash:intent.digest,cache,legacyAfter})+'\n');
    const created=evidence(p.names.created,await writeExclusivePrivateFile(join(fdPath(parents.hardened.handle),p.names.created),createdBytes),createdBytes);
    await parents.hardened.handle.sync();
    const observation=Object.freeze({...interim,created});await assertApprovedRestoreCacheContinuation(...scope,p.continuation,observation);
    if(!equal(await verifyFixedAfter(scope,parents,anchors,p.original,cache),legacyAfter))throw unavailable();
    const proof=Object.freeze(Object.create(null)) as ApprovedRestoreCacheEnrollment;
    bindings.set(proof,{scope:[...scope],continuation:p.continuation,observation,installedRecordHash:p.installedRecordHash,intentBytes,createdBytes,original:p.original});return proof;
  }finally{await closeRotationHandles(handles);}
}
export async function assertApprovedRestoreCacheEnrollment(...args:[...CacheEnrollmentScope,proof:unknown]){
  const scope=args.slice(0,8) as CacheEnrollmentScope,proof=args[8],b=proof&&typeof proof==='object'?bindings.get(proof):undefined;
  if(!b||!scopeMatches(scope,b.scope)||!b.observation.created||!b.observation.cache)throw unavailable();
  const handles:FileHandle[]=[];
  try{
    const {parents,anchors}=await fixed(scope,handles);const {intent,created,cache,legacyAfter}=b.observation;
    await readMarker(parents,intent,b.intentBytes,handles);await readMarker(parents,created,b.createdBytes,handles);
    await assertApprovedRestoreCacheContinuation(...scope,b.continuation,b.observation);
    if(!equal(await verifyFixedAfter(scope,parents,anchors,b.original,cache),legacyAfter))throw unavailable();
    await readMarker(parents,intent,b.intentBytes,handles);await readMarker(parents,created,b.createdBytes,handles);
    return Object.freeze({cacheName,cache,legacyAfter,installedRecordHash:b.installedRecordHash,enrollmentIntentHash:intent.digest,enrollmentCreatedHash:created.digest});
  }catch(error){bindings.delete(proof as object);throw error;}finally{await closeRotationHandles(handles);}
}

/** Exact same privately enrolled child and both immutable original records,
 * only for the distinct actual startup-marker issuer. No raw marker names. */
export async function assertApprovedRestoreCacheEnrollmentForStartup(...args:[...StartupMarkerScope,markerProof:unknown]):Promise<void>{
  const startupScope=args.slice(0,10) as StartupMarkerScope,proof=startupScope[8],scope=startupScope.slice(0,8) as CacheEnrollmentScope;
  const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;
  if(!b||!scopeMatches(scope,b.scope)||!b.observation.created||!b.observation.cache)throw unavailable();
  const handles:FileHandle[]=[];
  try{
    const {parents,anchors}=await fixed(scope,handles),{intent,created,cache,legacyAfter}=b.observation;
    await readMarker(parents,intent,b.intentBytes,handles);await readMarker(parents,created,b.createdBytes,handles);
    if(!equal(await verifyFixedAfter(scope,parents,anchors,b.original,cache),legacyAfter))throw unavailable();
    await readMarker(parents,intent,b.intentBytes,handles);await readMarker(parents,created,b.createdBytes,handles);
    const {assertApprovedRestoreCacheContinuationForStartup}=await import('./approved-restore-cache-continuation.js');
    await assertApprovedRestoreCacheContinuationForStartup(scope,b.continuation,b.observation,startupScope,args[10]);
  }catch(error){bindings.delete(proof as object);throw error;}finally{await closeRotationHandles(handles);}
}

/** Original enrolled cache binding only; actual running scope is distinct
 * from stopped/pristine evidence and still requires the exact held pair. */
export async function assertApprovedRestoreCacheEnrollmentForRunning(...args:[...RunningExecutionScope,runningProof:unknown]):Promise<void>{
  const runningScope=args.slice(0,12) as RunningExecutionScope,proof=runningScope[8],scope=runningScope.slice(0,8) as CacheEnrollmentScope;
  const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;
  if(!b||!scopeMatches(scope,b.scope)||!b.observation.created||!b.observation.cache)throw unavailable();
  try{const {assertApprovedRestoreCacheContinuationForRunning}=await import('./approved-restore-cache-continuation.js');await assertApprovedRestoreCacheContinuationForRunning(scope,b.continuation,b.observation,runningScope,args[12]);}
  catch(error){bindings.delete(proof as object);throw error;}
}

export async function assertApprovedRestoreCacheEnrollmentForPostbind(postbindScope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown):Promise<void>{
  const proof=postbindScope[8],scope=postbindScope.slice(0,8) as CacheEnrollmentScope,b=proof&&typeof proof==='object'?bindings.get(proof):undefined;
  if(!b||!scopeMatches(scope,b.scope)||!b.observation.created||!b.observation.cache)throw unavailable();
  try{const {assertApprovedRestoreCacheContinuationForPostbind}=await import('./approved-restore-cache-continuation.js');await assertApprovedRestoreCacheContinuationForPostbind(scope,b.continuation,b.observation,postbindScope,prebind,controller,topologyProof);}
  catch(error){bindings.delete(proof as object);throw error;}
}
