import {captureRetiredArchiveSnapshot,verifyRetiredArchiveSnapshot,type RetiredArchiveSnapshot} from './approved-restore-retired-archives.js';
import type {ApprovedRestoreRecord} from './approved-restore-journal-record.js';
import type {assertApprovedRuntimeOwnerLease,ActualRuntimeLockLease} from './actual-runtime-lock.mjs';
import type {assertApprovedRestoreOperationAfterBind} from './approved-restore-review.js';
import {mkdir,rmdir,unlink,type FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from './approved-restore-api-prebind.js';
import {assertApprovedRestoreFencedReadyMarkers,readApprovedRestoreApiReadyMarkerScope} from './approved-restore-fenced-ready-markers.js';
import {assertApprovedRestorePostbindArchiveScope,readApprovedRestorePostbindTopologyBaseline} from './approved-restore-postbind-topology.js';
import {readApprovedRestoreRunningScopeAfterBind} from './approved-restore-running-transition.js';
import {readApprovedInstalledRestoreTranscriptAfterBind} from './approved-restore-journal.js';
import {decodeApprovedRestoreRecord} from './approved-restore-journal-record.js';
import {encodeApprovedRestoreStartupRecord,type ApprovedRestoreStartupRecord} from './approved-restore-startup-record.js';
import {approvedRestoreHistoryFileNames,approvedRestoreHistoryRecordName,encodeApprovedRestoreHistoryRecord,historyRecordHash,initialApprovedRestoreHistoryRecord,nextApprovedRestoreHistoryRecord,type ApprovedRestoreHistoryRecord} from './approved-restore-history-record.js';
import {inspectApprovedRestoreHistory,inspectRelocatedPendingRestoreHistory,readRetiredRestoreHistory} from './approved-restore-history-readback.js';
import {cacheMarkerEvidence} from './restore-cache-enrollment-topology.js';
import type {PrivateCacheMarkerEvidence} from './approved-restore-cache-enrollment.js';
import {directoryIdentity} from './restore-physical-roots.js';
import {verifyApprovedRestoreRenameHelper,executeApprovedRestoreHistoryRelocation,assertApprovedRestoreHistoryRenameResult} from './restore-rename-helper.mjs';
import {closeRotationHandles,fdPath,listBoundedNames,metadata,openMaintenanceParents,openPrivateFile,privateDirectory,readPrivateBytes,verifyDirectory,verifyRotationScope,writeExclusivePrivateFile,type PrivateDirectory,type MaintenanceParents} from './maintenance-rotation-files.js';

declare const brand:unique symbol;
export interface ApprovedRestoreHistoryRetirement{readonly [brand]:true}
export interface HistoryActiveTopology{readonly fence:PrivateCacheMarkerEvidence;readonly bytes:Buffer;readonly record?:ApprovedRestoreHistoryRecord;readonly relocated?:true;readonly activeRetired?:true;readonly fenceRemoved?:true;readonly policy?:PrivateCacheMarkerEvidence}
const unavailable=()=>Error('Exact full restore history retirement unavailable. Keep both gates fenced; preserve all files.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
interface Binding{readonly scope:RestoreApiPrebindScope;readonly prebind:ApprovedRestoreApiPrebind;readonly controller:unknown;readonly topologyProof:unknown;readonly readyProof:unknown;readonly helper:unknown;readonly fence:PrivateCacheMarkerEvidence;readonly bytes:Buffer;record?:ApprovedRestoreHistoryRecord;relocated?:true;nativeConsumed?:true;activeRetired?:true;fenceRemoved?:true;policy?:PrivateCacheMarkerEvidence;failed:boolean;busy:boolean}
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function exact(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown,readyProof:unknown,proof:unknown){
  const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;if(!b||b.failed||b.prebind!==prebind||b.controller!==controller||b.topologyProof!==topologyProof||b.readyProof!==readyProof||!b.scope.every((x,i)=>scope[i]===x))throw unavailable();return b;
}
async function readFile(parent:PrivateDirectory,name:string,handles:FileHandle[]){const file=await openPrivateFile(join(fdPath(parent.handle),name),256n*1024n,handles),bytes=await readPrivateBytes(file);return {bytes,evidence:cacheMarkerEvidence(name,file.info,bytes)};}
/** Active exact retirement fence. This private proof is checked with the
 * original fresh child and held pair. No caller-supplied filename exempted. */
export async function readApprovedRestoreHistoryActiveScope(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown,readyProof:unknown,historyProof:unknown):Promise<HistoryActiveTopology>{
  const b=exact(scope,prebind,controller,topologyProof,readyProof,historyProof),[root,lease]=scope,handles:FileHandle[]=[];
  if(!b.busy)throw unavailable();
  try{const parents=await openMaintenanceParents(root,lease,handles);
    if(b.fenceRemoved){if(await metadata(join(fdPath(parents.hardened.handle),b.fence.name))||!b.policy||b.record?.phase!=='retirement-sealed')throw unavailable();}
    else{const file=await readFile(parents.hardened,b.fence.name,handles);if(!file.bytes.equals(b.bytes)||!equal(file.evidence,b.fence))throw unavailable();}
    await verifyRotationScope(root,lease,parents);
    if(b.record){const read=b.relocated&&b.record.phase==='relocation-intent'?await inspectRelocatedPendingRestoreHistory(root,lease,b.record.operationId):await inspectApprovedRestoreHistory(root,lease,b.record.operationId);if(!equal(read.record,b.record))throw unavailable();}
    return {fence:structuredClone(b.fence),bytes:Buffer.from(b.bytes),...(b.record?{record:structuredClone(b.record)}:{}),...(b.relocated?{relocated:true as const}:{}),...(b.activeRetired?{activeRetired:true as const}:{}),...(b.fenceRemoved?{fenceRemoved:true as const}:{}),...(b.policy?{policy:structuredClone(b.policy)}:{})};
  }finally{await closeRotationHandles(handles);}
}
async function originalTranscript(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown,readyProof:unknown){
  const ready=await assertApprovedRestoreFencedReadyMarkers(scope,prebind,controller,topologyProof,readyProof),baseline=readApprovedRestorePostbindTopologyBaseline(scope,prebind,topologyProof);
  const installed=await readApprovedInstalledRestoreTranscriptAfterBind(scope,prebind,controller),record=decodeApprovedRestoreRecord(installed.at(-1)!);
  const {startup,running}=await readApprovedRestoreRunningScopeAfterBind(scope,prebind,controller,baseline.grant.record),newMarkers=await readApprovedRestoreApiReadyMarkerScope(scope,prebind,controller,topologyProof,readyProof);
  if(!running.inventory||!newMarkers.fencedReady||!equal(ready,newMarkers.fencedReady.record)||installed.length!==22||record.phase!=='install-verified'||!record.switchProgress?.completion||!record.install?.stage)throw unavailable();
  const startupBytes=[startup.record,running.record,running.inventory.record,newMarkers.apiStarted.record,ready].map(encodeApprovedRestoreStartupRecord);
  return {record,ready,bytes:[...installed,...startupBytes].map(value=>Buffer.from(value))};
}
async function activeFiles(hard:PrivateDirectory,transcript:Awaited<ReturnType<typeof originalTranscript>>,handles:FileHandle[]){
  const journal=await privateDirectory(join(fdPath(hard.handle),'.full-restore-journal'),join(hard.canonical,'.full-restore-journal'),handles),names=approvedRestoreHistoryFileNames(transcript.record.operationId),files=[];
  for(const [index,name] of names.entries()){
    const file=await readFile(index<22?journal:hard,name.source,handles);
    if(index<27?!file.bytes.equals(transcript.bytes[index]!):file.evidence.digest!==(index===27?transcript.ready.enrollmentIntentHash:transcript.ready.enrollmentCreatedHash))throw unavailable();files.push(file);
  }
  if(!equal(await listBoundedNames(journal,23),names.slice(0,22).map(n=>n.source).sort()))throw unavailable();return {journal,files,names};
}
async function openHistory(root:string,lease:unknown,parents:MaintenanceParents,operation:string,handles:FileHandle[]){
  const hard=parents.hardened,path=join(fdPath(hard.handle),'.full-restore-history');
  if(!await metadata(path)){await mkdir(path,{mode:0o700});await hard.handle.sync();}
  const history=await privateDirectory(path,join(hard.canonical,'.full-restore-history'),handles);
  if(history.info.dev!==hard.info.dev)throw unavailable();
  for(const entry of await listBoundedNames(history,256)){if(entry===operation)throw unavailable();await readRetiredRestoreHistory(root,lease,entry);}
  const opPath=join(fdPath(history.handle),operation);await mkdir(opPath,{mode:0o700});await history.handle.sync();
  const op=await privateDirectory(opPath,join(history.canonical,operation),handles);await verifyRotationScope(root,lease,parents,[history,op]);return {history,op};
}
function fenceBytes(ready:ApprovedRestoreStartupRecord){return Buffer.from(JSON.stringify({version:1,kind:'approved-restore-retirement-intent',operationId:ready.operationId,ownerBootId:ready.ownerBootId,freshApiBootId:ready.freshApiBootId,installedRecordHash:ready.installedRecordHash,readinessHash:historyRecordHash(encodeApprovedRestoreStartupRecord(ready))})+'\n');}
async function copyHistory(op:PrivateDirectory,active:Awaited<ReturnType<typeof activeFiles>>){
  const copies=[];for(const [i,source] of active.files.entries()){
    const name=active.names[i]!.destination,info=await writeExclusivePrivateFile(join(fdPath(op.handle),name),source.bytes);copies.push({source:source.evidence,destination:cacheMarkerEvidence(name,info,source.bytes)});
  }
  await op.handle.sync();return copies;
}
/** Actual genuine fresh controller and held pair required before the first
 * retirement fence/copy. Only immutable journal/history bytes are copied;
 * no old root is moved or removed in this step. */
export async function prepareApprovedRestoreHistoryRetirement(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown,readyProof:unknown,helper:unknown):Promise<ApprovedRestoreHistoryRetirement>{
  if(!readyProof||typeof readyProof!=='object'||attempted.has(readyProof))throw unavailable();attempted.add(readyProof);
  const [root,lease]=scope,transcript=await originalTranscript(scope,prebind,controller,topologyProof,readyProof),{record,ready}=transcript,handles:FileHandle[]=[];let b:Binding|undefined;
  try{
    await verifyApprovedRestoreRenameHelper(root,lease,helper);const parents=await openMaintenanceParents(root,lease,handles),hard=parents.hardened;
    const active=await activeFiles(hard,transcript,handles),name='.full-restore-preserved-retirement-'+record.operationId+'.intent.json',bytes=fenceBytes(ready),path=join(fdPath(hard.handle),name);
    if(await metadata(path))throw unavailable();await verifyRotationScope(root,lease,parents,[active.journal]);
    await assertApprovedRestoreFencedReadyMarkers(scope,prebind,controller,topologyProof,readyProof);
    const fence=cacheMarkerEvidence(name,await writeExclusivePrivateFile(path,bytes),bytes);await hard.handle.sync();
    const proof=Object.freeze(Object.create(null)) as ApprovedRestoreHistoryRetirement;
    b={scope:[...scope],prebind,controller,topologyProof,readyProof,helper,fence,bytes,busy:true,failed:false};bindings.set(proof,b);
    await assertApprovedRestorePostbindArchiveScope(scope,prebind,controller,topologyProof,readyProof,proof);
    const {history,op}=await openHistory(root,lease,parents,record.operationId,handles),copies=await copyHistory(op,active),progress=record.switchProgress!,complete=progress.completion!;
    const copy=initialApprovedRestoreHistoryRecord({operationId:ready.operationId,ownerBootId:ready.ownerBootId,previousApiBootId:ready.previousApiBootId,freshApiBootId:ready.freshApiBootId,installedRecordHash:ready.installedRecordHash,transcriptHash:ready.transcriptHash,inventoryHash:ready.inventoryHash,selectedDigest:record.selected.digest,safetyDigest:record.safety!.digest,imageId:ready.imageId,platform:ready.platform,contextKey:ready.contextKey,movementContext:ready.movementContext,hardenedRootIdentity:progress.hardenedRootIdentity,historyRootIdentity:directoryIdentity(history.info),historyOperationIdentity:directoryIdentity(op.info),preservedRootIdentity:progress.preservedRootIdentity,stageRootIdentity:record.install!.stage!.rootIdentity,legacy:complete.live.legacy.identity,appState:complete.live.appState.identity,cache:ready.cacheIdentity,preserved:complete.preserved,fence,copies});
    await assertApprovedRestorePostbindArchiveScope(scope,prebind,controller,topologyProof,readyProof,proof);await verifyRotationScope(root,lease,parents,[history,op]);
    await writeExclusivePrivateFile(join(fdPath(op.handle),approvedRestoreHistoryRecordName(copy)),Buffer.from(encodeApprovedRestoreHistoryRecord(copy)));await op.handle.sync();
    if(!equal((await inspectApprovedRestoreHistory(root,lease,record.operationId)).record,copy))throw unavailable();b.record=copy;
    await assertApprovedRestorePostbindArchiveScope(scope,prebind,controller,topologyProof,readyProof,proof);b.busy=false;return proof;
  }catch(error){if(b)b.failed=true;throw error;}finally{try{await closeRotationHandles(handles);}catch(error){if(b)b.failed=true;throw error;}}
}

export type HistoryRetirementScope=[scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown,readyProof:unknown,historyProof:unknown];
async function held(args:HistoryRetirementScope,b:Binding){if(b.activeRetired)await (await import('./approved-restore-postbind-topology.js')).assertApprovedRestoreFinalHistoryArchiveScope(...args);else await assertApprovedRestorePostbindArchiveScope(...args);if(!b.record)throw unavailable();}
async function appendHistory(args:HistoryRetirementScope,b:Binding,phase:ApprovedRestoreHistoryRecord['phase']){
  const [scope]=args,[root,lease]=scope,prior=b.record;if(!prior)throw unavailable();const next=nextApprovedRestoreHistoryRecord(prior,phase),handles:FileHandle[]=[];
  try{const parents=await openMaintenanceParents(root,lease,handles),hard=parents.hardened,history=await privateDirectory(join(fdPath(hard.handle),'.full-restore-history'),join(hard.canonical,'.full-restore-history'),handles),op=await privateDirectory(join(fdPath(history.handle),prior.operationId),join(history.canonical,prior.operationId),handles);
    if(!equal(directoryIdentity(history.info),prior.historyRootIdentity)||!equal(directoryIdentity(op.info),prior.historyOperationIdentity))throw unavailable();
    await verifyRotationScope(root,lease,parents,[history,op]);await held(args,b);
    await writeExclusivePrivateFile(join(fdPath(op.handle),approvedRestoreHistoryRecordName(next)),Buffer.from(encodeApprovedRestoreHistoryRecord(next)));await op.handle.sync();b.record=next;
    await held(args,b);
  }finally{await closeRotationHandles(handles);}
}
function nativeProjection(b:Binding){const r=b.record;if(!r||r.phase!=='relocation-intent'||b.relocated)throw unavailable();return Object.freeze({operationId:r.operationId,action:'retire-preservation' as const,source:r.preservedRootIdentity,hardenedRootIdentity:r.hardenedRootIdentity,historyRootIdentity:r.historyRootIdentity,historyOperationIdentity:r.historyOperationIdentity});}
/** Actual fixed helper's direct one-use consumer; only same exact genuine
 * durable intent and private scope, never raw projected identities. */
export async function consumeApprovedRestoreHistoryRelocation(root:string,lease:unknown,artifactProof:unknown,args:HistoryRetirementScope){
  const b=exact(...args);if(!b.busy||b.nativeConsumed||b.helper!==artifactProof||args[0][0]!==root||args[0][1]!==lease)throw unavailable();b.nativeConsumed=true;
  const request=nativeProjection(b);await held(args,b);return request;
}
export async function recheckConsumedApprovedRestoreHistoryRelocation(root:string,lease:unknown,artifactProof:unknown,args:HistoryRetirementScope){
  const b=exact(...args);if(!b.busy||!b.nativeConsumed||b.helper!==artifactProof||args[0][0]!==root||args[0][1]!==lease)throw unavailable();
  const request=nativeProjection(b);await held(args,b);return request;
}
/** Single fixed no-replace preserved history relocation, no fallback. Old
 * physical roots survive uncertain status and remain fenced. */
export async function relocateApprovedRestorePreservation(...args:HistoryRetirementScope):Promise<void>{
  const b=exact(...args),[scope]=args,[root,lease]=scope;if(b.busy||b.record?.phase!=='copy-sealed'||b.nativeConsumed)throw unavailable();b.busy=true;
  try{
    await appendHistory(args,b,'relocation-intent');
    const result=await executeApprovedRestoreHistoryRelocation(root,lease,b.helper,args);
    await assertApprovedRestoreHistoryRenameResult(root,lease,b.helper,args,result);
    b.relocated=true;await held(args,b);
    await assertApprovedRestoreHistoryRenameResult(root,lease,b.helper,args,result);
    await appendHistory(args,b,'preservation-retained');
  }catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}

/** Actual final history projection, only while the same private retirement
 * writer checks a durable active-retirement state. */
export async function readApprovedRestoreRetiredStartupIntent(args:HistoryRetirementScope):Promise<ApprovedRestoreStartupRecord>{
  const b=exact(...args),[scope]=args;if(!b.busy||!b.activeRetired||!b.record)throw unavailable();
  const history=await inspectApprovedRestoreHistory(scope[0],scope[1],b.record.operationId);if(!equal(history.record,b.record))throw unavailable();
  const {decodeApprovedRestoreStartupRecord}=await import('./approved-restore-startup-record.js');return decodeApprovedRestoreStartupRecord(history.copies[22]!.toString('utf8'));
}
async function removeExact(parent:PrivateDirectory,expected:PrivateCacheMarkerEvidence){
  const handles:FileHandle[]=[];try{const current=await readFile(parent,expected.name,handles);if(!equal(current.evidence,expected))throw unavailable();
    await unlink(join(fdPath(parent.handle),expected.name));await parent.handle.sync();if(await metadata(join(fdPath(parent.handle),expected.name)))throw unavailable();
  }finally{await closeRotationHandles(handles);}
}
async function retireActive(args:HistoryRetirementScope,b:Binding){
  const [scope]=args,[root,lease]=scope,r=b.record;if(!r||r.phase!=='active-retirement-intent'||!b.relocated)throw unavailable();const handles:FileHandle[]=[];
  try{const parents=await openMaintenanceParents(root,lease,handles),hard=parents.hardened,journal=await privateDirectory(join(fdPath(hard.handle),'.full-restore-journal'),join(hard.canonical,'.full-restore-journal'),handles);
    const stageName='.full-restore-review-'+r.operationId,stage=await privateDirectory(join(fdPath(hard.handle),stageName),join(hard.canonical,stageName),handles);
    if(!equal(directoryIdentity(stage.info),r.stageRootIdentity)||(await listBoundedNames(stage,1)).length||!equal(await listBoundedNames(journal,23),r.copies.slice(0,22).map(c=>c.source.name).sort()))throw unavailable();
    for(const [index,c] of r.copies.entries()){const current=await readFile(index<22?journal:hard,c.source.name,handles);if(!equal(current.evidence,c.source))throw unavailable();}
    await verifyRotationScope(root,lease,parents,[journal,stage]);await held(args,b);
    for(const [index,c] of r.copies.entries())await removeExact(index<22?journal:hard,c.source);
    if((await listBoundedNames(journal,1)).length||(await listBoundedNames(stage,1)).length)throw unavailable();await verifyRotationScope(root,lease,parents,[journal,stage]);
    await rmdir(join(fdPath(hard.handle),'.full-restore-journal'));await hard.handle.sync();await verifyDirectory(stage);if((await listBoundedNames(stage,1)).length)throw unavailable();await rmdir(join(fdPath(hard.handle),stageName));await hard.handle.sync();
    if(await metadata(join(fdPath(hard.handle),'.full-restore-journal'))||await metadata(join(fdPath(hard.handle),stageName)))throw unavailable();b.activeRetired=true;
  }finally{await closeRotationHandles(handles);}
}
export const restoredSdkPolicyMarkerName='.personal-budget-restored-sdk-cache.json';
export function retiredRestorePolicyBytes(record:ApprovedRestoreHistoryRecord):Buffer{
  if(record.phase!=='retirement-sealed')throw unavailable();
  return Buffer.from(JSON.stringify({version:1,kind:'approved-restored-sdk-cache',cacheName:'sdk-cache-v1',selection:'explicit-only',operationId:record.operationId,installedRecordHash:record.installedRecordHash,retiredHistoryHash:historyRecordHash(encodeApprovedRestoreHistoryRecord(record)),imageId:record.imageId,platform:record.platform,legacy:record.legacy,appState:record.appState,cache:record.cache})+'\n');
}
async function writePolicy(args:HistoryRetirementScope,b:Binding){
  const [scope]=args,[root,lease]=scope,r=b.record;if(!r||r.phase!=='retirement-sealed'||!b.activeRetired)throw unavailable();const handles:FileHandle[]=[];
  try{const parents=await openMaintenanceParents(root,lease,handles),hard=parents.hardened,legacy=await privateDirectory(join(fdPath(hard.handle),'actual-api'),join(hard.canonical,'actual-api'),handles),bytes=retiredRestorePolicyBytes(r),path=join(fdPath(legacy.handle),restoredSdkPolicyMarkerName);
    if(!equal(directoryIdentity(legacy.info),r.legacy)||await metadata(path))throw unavailable();await verifyRotationScope(root,lease,parents,[legacy]);await held(args,b);
    b.policy=cacheMarkerEvidence(restoredSdkPolicyMarkerName,await writeExclusivePrivateFile(path,bytes),bytes);await legacy.handle.sync();await held(args,b);
    await verifyRotationScope(root,lease,parents,[legacy]);await held(args,b);await removeExact(hard,b.fence);b.fenceRemoved=true;await held(args,b);
  }finally{await closeRotationHandles(handles);}
}
/** Explicit fixed retirement only after native preserved move is durably
 * verified. No recursive deletion, replacement, retry or automatic rollback. */
export async function retireApprovedRestoreHistory(...args:HistoryRetirementScope):Promise<void>{
  const b=exact(...args);if(b.busy||b.record?.phase!=='preservation-retained'||!b.relocated||b.activeRetired)throw unavailable();b.busy=true;
  try{await appendHistory(args,b,'active-retirement-intent');await retireActive(args,b);await held(args,b);await appendHistory(args,b,'active-retired');await appendHistory(args,b,'retirement-sealed');await writePolicy(args,b);}
  catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}

declare const admissionBrand:unique symbol;
export interface ApprovedRestoreRetiredAdmission{readonly [admissionBrand]:true}
interface RetiredAdmissionBinding{readonly args:HistoryRetirementScope;readonly owner:Awaited<ReturnType<typeof assertApprovedRuntimeOwnerLease>>;readonly history:ApprovedRestoreHistoryRecord;readonly policyHash:string;readonly installed:ApprovedRestoreRecord;readonly archives:RetiredArchiveSnapshot;readonly readiness:Awaited<ReturnType<typeof assertApprovedRestoreOperationAfterBind>>['readiness'];lease?:unknown;busy:boolean;failed:boolean}
const retiredAdmissions=new WeakMap<object,RetiredAdmissionBinding>(),admissionAttempts=new WeakSet<object>();
/** Old live lease: final immutable retired history, exact active cache
 * policy and positive held pair, same genuine still-fenced child. */
export async function prepareApprovedRestoreRetiredAdmission(...args:HistoryRetirementScope):Promise<ApprovedRestoreRetiredAdmission>{
  const b=exact(...args),[scope,prebind,controller]=args,[root,lease]=scope,r=b.record,historyProof=args[5];
  if(!r||r.phase!=='retirement-sealed'||!b.activeRetired||!b.fenceRemoved||!b.policy||b.busy||!historyProof||typeof historyProof!=='object'||admissionAttempts.has(historyProof))throw unavailable();
  admissionAttempts.add(historyProof);b.busy=true;
  try{
    const {assertApprovedRuntimeOwnerLease}=await import('./actual-runtime-lock.mjs'),{assertApprovedRestoreOperationAfterBind}=await import('./approved-restore-review.js'),{readVerifiedRetiredRestorePolicy}=await import('./approved-restore-active-policy.js');
    const authority=await assertApprovedRestoreOperationAfterBind(scope,prebind,controller),owner=await assertApprovedRuntimeOwnerLease(root,lease,r.ownerBootId),active=await readVerifiedRetiredRestorePolicy(root,lease);
    if(!active.history||!active.policyHash||!equal(active.history.record,r)||active.policyHash!==b.policy.digest||authority.freshApiBootId!==r.freshApiBootId)throw unavailable();
    const installed=decodeApprovedRestoreRecord(active.history.copies[21]!.toString('utf8')),archives=await captureRetiredArchiveSnapshot(root,lease,installed);
    if(authority.reservation.keyExpectation.kind!=='existing'||!equal(archives.key,authority.reservation.keyExpectation.identity))throw unavailable();await held(args,b);
    const proof=Object.freeze(Object.create(null)) as ApprovedRestoreRetiredAdmission;
    retiredAdmissions.set(proof,{args,owner,history:r,policyHash:active.policyHash,installed,archives,readiness:authority.readiness,busy:false,failed:false});return proof;
  }catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}
function retiredAdmissionBinding(root:string,freshLease:unknown,proof:unknown,controller:unknown){
  const b=proof&&typeof proof==='object'?retiredAdmissions.get(proof):undefined;if(!b||b.failed||b.busy||b.args[0][0]!==root||b.args[0][1]===freshLease||b.args[2]!==controller||b.lease&&b.lease!==freshLease)throw unavailable();return b;
}
/** Fresh actual owner lease, same exact owner and controller generation.
 * This readback is not a generic ordinary startup or child grant. */
export async function assertApprovedRestoreRetiredAdmission(root:string,freshLease:ActualRuntimeLockLease,proof:unknown,controller:unknown){
  const b=retiredAdmissionBinding(root,freshLease,proof,controller);b.busy=true;
  try{
    const {assertApprovedRuntimeOwnerLease}=await import('./actual-runtime-lock.mjs'),{assertApprovedRestoredApiFencedAfterRetirement}=await import('./maintenance-owned-children.mjs'),{readVerifiedRetiredRestorePolicy}=await import('./approved-restore-active-policy.js');
    const r=b.history,owner=await assertApprovedRuntimeOwnerLease(root,freshLease,r.ownerBootId);if(owner!==b.owner)throw unavailable();b.lease=freshLease;
    const active=await readVerifiedRetiredRestorePolicy(root,freshLease);if(!active.history||active.policyHash!==b.policyHash||!equal(active.history.record,r))throw unavailable();
    await verifyRetiredArchiveSnapshot(root,freshLease,r.ownerBootId,b.installed,b.archives);
    const {assertApprovedRestoreRunningAfterFreshLease}=await import('./approved-restore-running-transition.js');await assertApprovedRestoreRunningAfterFreshLease(root,freshLease,b.args);
    const readiness=await assertApprovedRestoredApiFencedAfterRetirement(root,freshLease,controller,r.ownerBootId,r.operationId,r.freshApiBootId);
    if(!equal(readiness,b.readiness)||await assertApprovedRuntimeOwnerLease(root,freshLease,r.ownerBootId)!==b.owner)throw unavailable();
    const checked=await readVerifiedRetiredRestorePolicy(root,freshLease);if(!checked.history||checked.policyHash!==b.policyHash||!equal(checked.history.record,r))throw unavailable();
    if(!equal(await captureRetiredArchiveSnapshot(root,freshLease,b.installed),b.archives))throw unavailable();
    return Object.freeze({version:1 as const,kind:'retired-restore-admission' as const,ownerBootId:r.ownerBootId,operationId:r.operationId,freshApiBootId:r.freshApiBootId,retiredHistoryHash:checked.history.retiredHistoryHash,policyHash:b.policyHash,inventoryDigest:r.inventoryHash,contextKey:r.contextKey,movementContext:r.movementContext,cacheLocalId:readiness.cacheLocalId});
  }catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}
