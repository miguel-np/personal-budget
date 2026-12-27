import type {RestoreApiPrebindScope,ApprovedRestoreApiPrebind} from './approved-restore-api-prebind.js';
import { createHash } from 'node:crypto';
import type { ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import type { BigIntStats } from 'node:fs';
import { mkdir, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { parseBackupRestorationReservation } from '../services/api/src/backup-restoration.js';
import { assertApprovedRestoreInstallPlanEvidence } from './approved-restore-install-plan.js';
import { restoreOperationNames } from './restore-physical-roots.js';
import { assertApprovedRestoreOperationAuthority,assertApprovedRestoreOperationAfterBind } from './approved-restore-review.js';
import { recheckApprovedSelectedSourceBytes,recheckApprovedSelectedSourceDuringSafety,recheckApprovedRestoreSourceAndSafety,prepareApprovedSelectedSourceReceipt,describeApprovedSelectedSourceReceipt } from './full-restore-preflight.js';
import { assertBackupWorkspaceClear,assertPreparedCanonicalBackupStage,assertStandaloneKeyUnchanged,type StandaloneBackupKey } from './actual-backup-work.js';
import { assertDurableBackupPair } from './backup-durable-publication.js';
import { inspectRetiredMaintenanceClear } from './maintenance-journal-history.js';
import { closeRotationHandles,fdPath,metadata,openMaintenanceParents,privateDirectory,
  sameIdentity,verifyRotationScope,writeExclusivePrivateFile } from './maintenance-rotation-files.js';
import { approvedRestoreRecordName,canonicalApprovedRestoreInstallPlan,encodeApprovedRestoreRecord,initialApprovedRestoreRecord,nextApprovedRestoreRecord,
  type ApprovedRestoreRecord,type RestoreInstallPlan,type RestoreSwitchProgress,type RestoreMoveIntentEvidence } from './approved-restore-journal-record.js';

import {checkChain,verifyJournalMetadata,type RestoreJournalFileScope,type RestoreJournalRecordIdentity} from './approved-restore-journal-readback.js';

const journalName='.full-restore-journal',maxBytes=16_384n;
const unavailable=()=>Error('Unconfirmed approved full-restore journal. Preserve all existing files; no retry is authorized.');
type Authority=Awaited<ReturnType<typeof assertApprovedRestoreOperationAuthority>>;
type Scope=RestoreJournalFileScope;type RecordIdentity=RestoreJournalRecordIdentity;
interface Binding {
  readonly root:string;readonly lease:unknown;readonly permit:unknown;readonly reservationHash:string;readonly directories:readonly BigIntStats[];
  chain:RecordIdentity[];busy:boolean;poisoned:boolean;
  installPlan?:{readonly planProof:unknown;readonly safetyProof:unknown};
  stagedProof?:unknown;
  moveState?:{readonly preservationProof:unknown;pendingMoveProof?:unknown;completionProof?:unknown};
}
declare const journalBrand:unique symbol;
export interface ApprovedRestoreJournalHandle {readonly [journalBrand]:true}
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();

function projectIntent(authority:Authority):ApprovedRestoreRecord {
  const r=parseBackupRestorationReservation(authority.reservation);
  return initialApprovedRestoreRecord({operationId:r.operationId,ownerBootId:r.ownerBootId,apiBootId:r.apiBootId,
    contextKey:r.contextKey,movementContextHash:r.expectedMovementContext,
    reservationHash:createHash('sha256').update(JSON.stringify(r)).digest('hex'),
    imageId:r.source.imageId,platform:r.source.platform,selected:{name:r.source.source.label,digest:r.source.ciphertextDigest,
      manifestHash:r.source.manifestDigest,sizeBytes:r.source.sizeBytes}});
}
function dirs(scope:Scope):readonly BigIntStats[]{return [scope.parents.local.info,scope.parents.hardened.info,scope.journal.info];}
async function scope(root:string,lease:unknown,handles:FileHandle[],create=false):Promise<Scope>{
  const parents=await openMaintenanceParents(root,lease,handles);
  const path=join(fdPath(parents.hardened.handle),journalName);
  if(create){
    if(await metadata(path))throw unavailable();
    await verifyRotationScope(root,lease,parents);
    await mkdir(path,{mode:0o700});
    await parents.hardened.handle.sync();
  }
  const journal=await privateDirectory(path,join(parents.hardened.canonical,journalName),handles);
  return {parents,journal};
}
async function append(root:string,lease:unknown,fixed:Scope,prior:readonly RecordIdentity[],record:ApprovedRestoreRecord,finalEvidence?:()=>Promise<void>):Promise<RecordIdentity[]>{
  const bytes=Buffer.from(encodeApprovedRestoreRecord(record));
  if(bytes.length>Number(maxBytes))throw unavailable();
  await checkChain(root,lease,fixed,prior);
  if(finalEvidence)await finalEvidence();
  const info=await writeExclusivePrivateFile(join(fdPath(fixed.journal.handle),approvedRestoreRecordName(record)),bytes);
  await fixed.journal.handle.sync();
  const next=[...prior,{record,info}];
  await checkChain(root,lease,fixed,next);
  return next;
}
async function sourceGuard(root:string,lease:unknown,permit:unknown,reservationHash:string):Promise<void>{
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(projectIntent(authority).reservationHash!==reservationHash)throw unavailable();
  await recheckApprovedSelectedSourceBytes(root,lease,authority.reservation.ownerBootId,authority.selectedContinuity);
}
async function assertTargetAbsent(fixed:Scope,name:string):Promise<void>{
  const files:FileHandle[]=[];
  try{
    const backups=await privateDirectory(join(fdPath(fixed.parents.hardened.handle),'backups'),join(fixed.parents.hardened.canonical,'backups'),files);
    if(await metadata(join(fdPath(backups.handle),name))||await metadata(join(fdPath(backups.handle),name+'.sha256')))throw unavailable();
  }finally{await closeRotationHandles(files);}
}

/** Actual parent-issued consent/owner/paused proof only. No raw structural
 * request, source review, ordinary lease or synthetic capability can create it. */
export async function createApprovedRestoreJournal(root:string,lease:unknown,permit:unknown):Promise<ApprovedRestoreJournalHandle>{
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(!permit||typeof permit!=='object'||attempted.has(permit))throw unavailable();
  attempted.add(permit);
  const record=projectIntent(authority),handles:FileHandle[]=[];
  try{
    if((await inspectRetiredMaintenanceClear(root,lease)).kind!=='clear')throw unavailable();
    await assertBackupWorkspaceClear(root,lease,join(root,'.local','hardened','backups'));
    await sourceGuard(root,lease,permit,record.reservationHash);
    const fixed=await scope(root,lease,handles,true);
    await sourceGuard(root,lease,permit,record.reservationHash);
    const chain=await append(root,lease,fixed,[],record);
    const handle=Object.freeze(Object.create(null)) as ApprovedRestoreJournalHandle;
    bindings.set(handle,{root,lease,permit,reservationHash:record.reservationHash,directories:dirs(fixed),chain,busy:false,poisoned:false});
    return handle;
  }finally{await closeRotationHandles(handles);}
}
function readBinding(root:string,lease:unknown,handle:unknown):Binding{
  const binding=handle&&typeof handle==='object'?bindings.get(handle):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.poisoned)throw unavailable();
  return binding;
}
function bindingFor(root:string,lease:unknown,handle:unknown):Binding{
  const binding=readBinding(root,lease,handle);
  if(binding.busy)throw unavailable();
  return binding;
}
async function verifyBinding(root:string,lease:unknown,fixed:Scope,binding:Binding):Promise<void>{
  if(dirs(fixed).some((info,index)=>!sameIdentity(info,binding.directories[index]!)))throw unavailable();
  await checkChain(root,lease,fixed,binding.chain);
}
async function markUncertain(root:string,lease:unknown,fixed:Scope,binding:Binding):Promise<void>{
  try{
    const authority=await assertApprovedRestoreOperationAuthority(root,lease,binding.permit);
    if(projectIntent(authority).reservationHash!==binding.reservationHash)throw unavailable();
    await verifyBinding(root,lease,fixed,binding);
    const next=nextApprovedRestoreRecord(binding.chain.at(-1)!.record,{kind:'uncertain'});
    binding.chain=await append(root,lease,fixed,binding.chain,next);
  }catch{/* An incomplete or replaced journal stays preserved, never resumed. */}
}
/** Only the existing same-operation lease can plan the distinct safety archive.
 * This record precedes key access, staging and any Actual state change. */
export async function planApprovedRestoreSafety(root:string,lease:unknown,handle:unknown,archiveName:string):Promise<void>{
  const binding=bindingFor(root,lease,handle);
  const next=nextApprovedRestoreRecord(binding.chain.at(-1)!.record,{kind:'plan',name:archiveName});
  binding.busy=true;
  const handles:FileHandle[]=[];let fixed:Scope|undefined;
  try{
    fixed=await scope(root,lease,handles);
    await verifyBinding(root,lease,fixed,binding);
    await assertTargetAbsent(fixed,archiveName);
    await sourceGuard(root,lease,binding.permit,binding.reservationHash);
    await assertTargetAbsent(fixed,archiveName);
    binding.chain=await append(root,lease,fixed,binding.chain,next);
  }catch(error){
    binding.poisoned=true;
    if(fixed)await markUncertain(root,lease,fixed,binding);
    throw error;
  }finally{
    binding.busy=false;
    try{await closeRotationHandles(handles);}catch(error){binding.poisoned=true;throw error;}
  }
}
/** Structural status under the original opaque writer, not fresh authority. */
export async function inspectApprovedRestoreJournal(root:string,lease:unknown,handle:unknown):Promise<ApprovedRestoreRecord>{
  return inspectJournal(root,lease,handle,false);
}
async function inspectJournal(root:string,lease:unknown,handle:unknown,finalMetadata:boolean):Promise<ApprovedRestoreRecord>{
  const binding=readBinding(root,lease,handle),chain=binding.chain,files:FileHandle[]=[];
  try{
    const fixed=await scope(root,lease,files);
    await verifyBinding(root,lease,fixed,binding);
    const authority=await assertApprovedRestoreOperationAuthority(root,lease,binding.permit);
    if(projectIntent(authority).reservationHash!==binding.reservationHash)throw unavailable();
    if(finalMetadata){
      await verifyJournalMetadata(fixed,chain);
      if(readBinding(root,lease,handle)!==binding||binding.chain!==chain)throw unavailable();
    }
    return structuredClone(binding.chain.at(-1)!.record);
  }finally{await closeRotationHandles(files);}
}

async function checkedOriginalKey(root:string,lease:unknown,binding:Binding,key:StandaloneBackupKey):Promise<Authority>{
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,binding.permit);
  if(projectIntent(authority).reservationHash!==binding.reservationHash||authority.reservation.keyExpectation.kind!=='existing')throw unavailable();
  const identity=authority.reservation.keyExpectation.identity;
  if(Object.entries(identity).some(([field,value])=>String(key.identity[field as keyof BigIntStats])!==value))throw unavailable();
  await assertStandaloneKeyUnchanged(root,lease,key);
  return authority;
}
async function safetyGuard(root:string,lease:unknown,binding:Binding,key:StandaloneBackupKey,stageProof?:unknown):Promise<void>{
  await checkedOriginalKey(root,lease,binding,key);
  if(stageProof===undefined)await sourceGuard(root,lease,binding.permit,binding.reservationHash);
  else await recheckApprovedSelectedSourceDuringSafety(root,lease,binding.permit,stageProof);
  await checkedOriginalKey(root,lease,binding,key);
}
async function advanceSafety(root:string,lease:unknown,handle:unknown,key:StandaloneBackupKey,stageProof:unknown,
  operation:(binding:Binding)=>Promise<ApprovedRestoreRecord>,finalEvidence?:(record:ApprovedRestoreRecord)=>Promise<void>):Promise<void>{
  const binding=bindingFor(root,lease,handle);
  binding.busy=true;
  const handles:FileHandle[]=[];let fixed:Scope|undefined;
  try{
    fixed=await scope(root,lease,handles);
    await verifyBinding(root,lease,fixed,binding);
    await safetyGuard(root,lease,binding,key,stageProof);
    const next=await operation(binding);
    await safetyGuard(root,lease,binding,key,stageProof);
    binding.chain=await append(root,lease,fixed,binding.chain,next,finalEvidence?()=>finalEvidence(next):undefined);
  }catch(error){
    binding.poisoned=true;
    if(fixed)await markUncertain(root,lease,fixed,binding);
    throw error;
  }finally{
    binding.busy=false;
    try{await closeRotationHandles(handles);}catch(error){binding.poisoned=true;throw error;}
  }
}
/** Canonical publisher calls this after actual authenticated v4 preparation.
 * Publication is still unknown, and neither install nor restart is authorized. */
export async function recordApprovedRestorePrepared(root:string,lease:unknown,handle:unknown,stageProof:unknown,
  prepared:{readonly digest:string;readonly manifestHash:string},key:StandaloneBackupKey):Promise<void>{
  if(stageProof===undefined)throw unavailable();
  await advanceSafety(root,lease,handle,key,stageProof,async binding=>
    nextApprovedRestoreRecord(binding.chain.at(-1)!.record,{kind:'prepare',digest:prepared.digest,manifestHash:prepared.manifestHash}),
    async record=>assertPreparedCanonicalBackupStage(root,lease,stageProof,record.safety!.name,prepared.digest));
}
/** Durable link proof is not final safety authentication; immutable milestone
 * must be appended before the canonical engine retires its own stage. */
export async function recordApprovedRestoreDurablePair(root:string,lease:unknown,handle:unknown,stageProof:unknown,
  pair:unknown,key:StandaloneBackupKey):Promise<void>{
  if(stageProof===undefined)throw unavailable();
  await advanceSafety(root,lease,handle,key,stageProof,async binding=>{
    const verified=await assertDurableBackupPair(root,lease,pair);
    return nextApprovedRestoreRecord(binding.chain.at(-1)!.record,{kind:'publish',name:verified.archiveName,digest:verified.digest,sizeBytes:verified.sizeBytes});
  },async()=>{await assertDurableBackupPair(root,lease,pair);});
}
async function assertSafetyReceipt(root:string,lease:unknown,ownerBootId:string,receipt:unknown,record:ApprovedRestoreRecord):Promise<void>{
  if(!receipt||!record.safety)throw unavailable();
  const verified=await describeApprovedSelectedSourceReceipt(root,lease,ownerBootId,receipt);
  if(verified.source.label!==record.safety.name||verified.ciphertextDigest!==record.safety.digest||
     verified.manifestDigest!==record.safety.manifestHash||verified.sizeBytes!==record.safety.sizeBytes||
     verified.imageId!==record.imageId||verified.platform!==record.platform)throw unavailable();
}
/** After explicit own-stage retirement, independently authenticate the exact
 * new safety archive and unchanged original selected source and key. */
export async function verifyApprovedRestoreSafetyAfterPublication(root:string,lease:unknown,handle:unknown,key:StandaloneBackupKey):Promise<void>{
  let receipt:unknown,ownerBootId:string|undefined,permit:unknown;
  await advanceSafety(root,lease,handle,key,undefined,async binding=>{
    const record=binding.chain.at(-1)!.record;
    if(record.phase!=='safety-published'||!record.safety)throw unavailable();
    const authority=await checkedOriginalKey(root,lease,binding,key);
    ownerBootId=authority.reservation.ownerBootId;permit=binding.permit;
    receipt=(await prepareApprovedSelectedSourceReceipt(root,lease,ownerBootId,record.safety.name)).receipt;
    return nextApprovedRestoreRecord(record,{kind:'verify'});
  },async record=>{
    if(!ownerBootId)throw unavailable();
    await assertSafetyReceipt(root,lease,ownerBootId,receipt,record);
    await recheckApprovedRestoreSourceAndSafety(root,lease,permit,receipt);
  });
}

/** Exact same journal+permit scope for the private canonical backup engine.
 * During staging, source-only validation requires the exact opaque own stage. */
export async function assertApprovedRestoreSafetyContext(root:string,lease:unknown,handle:unknown,stageProof?:unknown):Promise<{
 readonly record:ApprovedRestoreRecord;readonly keyExpectation:Extract<Authority['reservation']['keyExpectation'],{kind:'existing'}>
}>{
  const binding=readBinding(root,lease,handle);
  const record=await inspectApprovedRestoreJournal(root,lease,handle);
  if(record.phase==='uncertain')throw unavailable();
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,binding.permit);
  if(projectIntent(authority).reservationHash!==binding.reservationHash||authority.reservation.keyExpectation.kind!=='existing')throw unavailable();
  if(stageProof===undefined)await sourceGuard(root,lease,binding.permit,binding.reservationHash);
  else await recheckApprovedSelectedSourceDuringSafety(root,lease,binding.permit,stageProof);
  return Object.freeze({record,keyExpectation:authority.reservation.keyExpectation});
}

/** Read-only reauthentication for the distinct published safety capability.
 * Historical journal verification alone does not establish current bytes. */
export async function assertVerifiedApprovedRestoreSafety(root:string,lease:unknown,handle:unknown):Promise<ApprovedRestoreRecord>{
  const {record}=await assertApprovedRestoreSafetyContext(root,lease,handle);
  if((record.phase!=='safety-verified'&&record.phase!=='install-planned')||!record.safety)throw unavailable();
  const binding=readBinding(root,lease,handle);
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,binding.permit);
  const owner=authority.reservation.ownerBootId;
  const {receipt}=await prepareApprovedSelectedSourceReceipt(root,lease,owner,record.safety.name);
  await sourceGuard(root,lease,binding.permit,binding.reservationHash);
  await assertSafetyReceipt(root,lease,owner,receipt,record);
  await recheckApprovedRestoreSourceAndSafety(root,lease,binding.permit,receipt);
  return record;
}

/** Requires the exact original opaque parent permit, not structural equality. */
export async function assertApprovedRestoreJournalAuthority(root:string,lease:unknown,handle:unknown,expectedPermit:unknown):Promise<void>{
  const binding=readBinding(root,lease,handle);
  if(!expectedPermit||binding.permit!==expectedPermit)throw unavailable();
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,expectedPermit);
  if(projectIntent(authority).reservationHash!==binding.reservationHash)throw unavailable();
}

/** A late failure after durable safety publication must not issue a token.
 * Preserve the exact historical pair and mark uncertainty if the same actual
 * journal/owner can still append; unknown or replaced records stay untouched. */
export async function markApprovedRestoreSafetyUncertain(root:string,lease:unknown,handle:unknown):Promise<void>{
  const binding=bindingFor(root,lease,handle),files:FileHandle[]=[];
  binding.busy=true;binding.poisoned=true;
  try{
    const fixed=await scope(root,lease,files);
    await markUncertain(root,lease,fixed,binding);
  }finally{binding.busy=false;await closeRotationHandles(files);}
}

const attemptedInstallPlans=new WeakSet<object>();
/** The actual physical plan proof and original verified safety proof are both
 * one-operation capabilities. A raw witness, copied token or new permit is
 * never accepted. This records intent before creating any retained stage. */
export async function planApprovedRestoreInstall(root:string,lease:ActualRuntimeLockLease,handle:unknown,permit:unknown,safetyProof:unknown,planProof:unknown):Promise<void>{
  const binding=bindingFor(root,lease,handle);
  if(binding.permit!==permit||binding.installPlan||!planProof||typeof planProof!=='object'||attemptedInstallPlans.has(planProof))throw unavailable();
  const preserved=await assertApprovedRestoreInstallPlanEvidence(root,lease,permit,handle,safetyProof,planProof);
  if(bindingFor(root,lease,handle)!==binding||binding.installPlan||attemptedInstallPlans.has(planProof))throw unavailable();
  const next=nextApprovedRestoreRecord(binding.chain.at(-1)!.record,{kind:'plan-install',preserved});
  attemptedInstallPlans.add(planProof);
  binding.busy=true;
  const handles:FileHandle[]=[];let fixed:Scope|undefined;
  try{
    fixed=await scope(root,lease,handles);
    await verifyBinding(root,lease,fixed,binding);
    const names=restoreOperationNames(next.operationId);
    binding.chain=await append(root,lease,fixed,binding.chain,next,async()=>{
      if(await metadata(join(fdPath(fixed!.parents.hardened.handle),names.stage))||
         await metadata(join(fdPath(fixed!.parents.hardened.handle),names.preserved)))throw unavailable();
      const observed=await assertApprovedRestoreInstallPlanEvidence(root,lease,permit,handle,safetyProof,planProof);
      if(JSON.stringify(canonicalApprovedRestoreInstallPlan({preserved:observed,stage:null}))!==JSON.stringify(next.install))throw unavailable();
    });
    binding.installPlan=Object.freeze({planProof,safetyProof});
  }catch(error){
    binding.poisoned=true;
    if(fixed)await markUncertain(root,lease,fixed,binding);
    throw error;
  }finally{
    binding.busy=false;
    try{await closeRotationHandles(handles);}catch(error){binding.poisoned=true;throw error;}
  }
}
/** Read-only journal identity for the same permit and safety proof. No source
 * or stage waiver; the actual scoped evidence guard is separately mandatory. */
export async function assertApprovedRestoreInstallJournal(root:string,lease:unknown,handle:unknown,permit:unknown,safetyProof:unknown):Promise<RestoreInstallPlan>{
  const binding=readBinding(root,lease,handle);
  if(!binding.installPlan||binding.permit!==permit||binding.installPlan.safetyProof!==safetyProof)throw unavailable();
  await assertApprovedRestoreJournalAuthority(root,lease,handle,permit);
  const record=await inspectApprovedRestoreJournal(root,lease,handle);
  if(!record.install||!['install-planned','install-staged','install-switching','preservation-open','install-moving','install-verified'].includes(record.phase))throw unavailable();
  return record.install;
}
/** Only the intact planned/staged state is eligible for stage work. A durable
 * switching record cannot be interpreted as permission to start another stage. */
export async function assertApprovedRestoreInstallPlan(root:string,lease:unknown,handle:unknown,permit:unknown,safetyProof:unknown):Promise<RestoreInstallPlan>{
  const install=await assertApprovedRestoreInstallJournal(root,lease,handle,permit,safetyProof);
  const record=await inspectApprovedRestoreJournal(root,lease,handle);
  if(record.phase!=='install-planned'&&record.phase!=='install-staged')throw unavailable();
  return install;
}

const attemptedStages=new WeakSet<object>();
type InstallAdvance='record-stage'|'begin-switch';
function stageBinding(root:string,lease:ActualRuntimeLockLease,handle:unknown,permit:unknown,safetyProof:unknown,stageProof:unknown,action:InstallAdvance):Binding{
  const binding=bindingFor(root,lease,handle),phase=binding.chain.at(-1)!.record.phase;
  if(!binding.installPlan||binding.permit!==permit||binding.installPlan.safetyProof!==safetyProof||!stageProof||typeof stageProof!=='object')throw unavailable();
  if(action==='record-stage'){
    if(phase!=='install-planned'||binding.stagedProof||attemptedStages.has(stageProof))throw unavailable();
    attemptedStages.add(stageProof);
  }else if(phase!=='install-staged'||binding.stagedProof!==stageProof)throw unavailable();
  return binding;
}
function stageRecord(before:ApprovedRestoreRecord,raw:RestoreInstallPlan,action:InstallAdvance):ApprovedRestoreRecord{
  const observed=canonicalApprovedRestoreInstallPlan(raw);
  if(!before.install||!observed.stage||JSON.stringify(before.install.preserved)!==JSON.stringify(observed.preserved))throw unavailable();
  if(action==='record-stage')return nextApprovedRestoreRecord(before,{kind:'record-staged',stage:observed.stage});
  if(JSON.stringify(before.install)!==JSON.stringify(observed))throw unavailable();
  return nextApprovedRestoreRecord(before,{kind:'begin-switch'});
}
async function advanceInstallStage(root:string,lease:ActualRuntimeLockLease,handle:unknown,permit:unknown,safetyProof:unknown,stageProof:unknown,action:InstallAdvance):Promise<void>{
  const {assertApprovedRestoreStagedPlan}=await import('./approved-restore-retained-stage.js');
  const binding=stageBinding(root,lease,handle,permit,safetyProof,stageProof,action);
  binding.busy=true;
  const handles:FileHandle[]=[];let fixed:Scope|undefined;
  try{
    fixed=await scope(root,lease,handles);
    await verifyBinding(root,lease,fixed,binding);
    const observed=await assertApprovedRestoreStagedPlan(root,lease,permit,handle,safetyProof,stageProof);
    const next=stageRecord(binding.chain.at(-1)!.record,observed,action);
    binding.chain=await append(root,lease,fixed,binding.chain,next,async()=>{
      const final=await assertApprovedRestoreStagedPlan(root,lease,permit,handle,safetyProof,stageProof);
      if(JSON.stringify(next.install)!==JSON.stringify(canonicalApprovedRestoreInstallPlan(final)))throw unavailable();
    });
    if(action==='record-stage')binding.stagedProof=stageProof;
  }catch(error){
    binding.poisoned=true;
    if(fixed)await markUncertain(root,lease,fixed,binding);
    throw error;
  }finally{
    binding.busy=false;
    try{await closeRotationHandles(handles);}catch(error){binding.poisoned=true;throw error;}
  }
}
/** Persist the exact retained physical stage witness from the actual scoped
 * source/safety/old-root authority, not a caller-supplied tree or directory. */
export async function recordApprovedRestoreStaged(root:string,lease:ActualRuntimeLockLease,handle:unknown,permit:unknown,safetyProof:unknown,stageProof:unknown):Promise<void>{
  await advanceInstallStage(root,lease,handle,permit,safetyProof,stageProof,'record-stage');
}
/** Durable uncertainty boundary only. It does NOT rename, replace or remove
 * any live root, nor issue a switch/restart capability. A future installer
 * owes its own exact same-operation current evidence immediately before effect. */
export async function beginApprovedRestoreSwitch(root:string,lease:ActualRuntimeLockLease,handle:unknown,permit:unknown,safetyProof:unknown,stageProof:unknown):Promise<void>{
  await advanceInstallStage(root,lease,handle,permit,safetyProof,stageProof,'begin-switch');
}

const attemptedMoveEvidence=new WeakSet<object>();
type MoveWriterScope=readonly [root:string,lease:ActualRuntimeLockLease,handle:unknown,permit:unknown,safetyProof:unknown,stageProof:unknown,preservationProof:unknown];
function exactMoveBinding(scope:MoveWriterScope,write:boolean):Binding{
  const [root,lease,handle,permit,safetyProof,stageProof,preservationProof]=scope;
  const binding=write?bindingFor(root,lease,handle):readBinding(root,lease,handle);
  if(!binding.installPlan||binding.permit!==permit||binding.installPlan.safetyProof!==safetyProof||binding.stagedProof!==stageProof||!stageProof)throw unavailable();
  if(binding.moveState&&binding.moveState.preservationProof!==preservationProof)throw unavailable();
  return binding;
}
function commonMoveScope(args:readonly [...MoveWriterScope,...unknown[]]):MoveWriterScope{
  const [root,lease,handle,permit,safetyProof,stageProof,preservationProof]=args;
  return [root,lease,handle,permit,safetyProof,stageProof,preservationProof];
}
function unusedEvidence(proof:unknown,scope:MoveWriterScope):object{
  if(!proof||typeof proof!=='object'||attemptedMoveEvidence.has(proof)||scope.slice(2,6).includes(proof))throw unavailable();
  return proof;
}
/** Private append only after genuine actual proof. The currently dormant
 * native mover cannot issue these proofs; ordinary/forged calls stop before
 * any new journal mutation. Repeat physical/authority checks after the exact
 * prior-chain check, immediately before the exclusive record write. */
async function appendMoveEvidence(scopeInput:MoveWriterScope,binding:Binding,before:ApprovedRestoreRecord,proof:object,
  event:()=>Promise<unknown>,commit:(binding:Binding)=>void):Promise<void>{
  const [root,lease,handle]=scopeInput;
  const initial=nextApprovedRestoreRecord(before,await event());
  if(bindingFor(root,lease,handle)!==binding||binding.chain.at(-1)!.record!==before||attemptedMoveEvidence.has(proof))throw unavailable();
  attemptedMoveEvidence.add(proof);binding.busy=true;
  const handles:FileHandle[]=[];let fixed:Scope|undefined;
  try{
    fixed=await scope(root,lease,handles);
    await verifyBinding(root,lease,fixed,binding);
    binding.chain=await append(root,lease,fixed,binding.chain,initial,async()=>{
      const verified=nextApprovedRestoreRecord(before,await event());
      if(JSON.stringify(verified)!==JSON.stringify(initial))throw unavailable();
    });
    commit(binding);
  }catch(error){
    binding.poisoned=true;
    if(fixed)await markUncertain(root,lease,fixed,binding);
    throw error;
  }finally{
    binding.busy=false;
    try{await closeRotationHandles(handles);}catch(error){binding.poisoned=true;throw error;}
  }
}
/** Record the exact new private preserved-directory identity only after its
 * genuine exclusive creation and parent fsync have been proven. No mkdir or
 * directory movement occurs here. */
export async function recordApprovedRestorePreservationOpen(...writer:MoveWriterScope):Promise<void>{
  const [root,lease,handle,permit,safetyProof,stageProof,preservationProof]=writer;
  const binding=exactMoveBinding(writer,true),before=binding.chain.at(-1)!.record;
  if(before.phase!=='install-switching'||binding.moveState||before.switchProgress)throw unavailable();
  const proof=unusedEvidence(preservationProof,writer);
  const {assertApprovedRestorePreservationOpen}=await import('./approved-restore-root-move.js');
  await appendMoveEvidence(writer,binding,before,proof,async()=>{
    const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
    if(projectIntent(authority).reservationHash!==binding.reservationHash)throw unavailable();
    const evidence=await assertApprovedRestorePreservationOpen(root,lease,permit,handle,safetyProof,stageProof,preservationProof);
    if(JSON.stringify(evidence.hardenedRootIdentity)!==JSON.stringify(authority.reservation.directories.hardened))throw unavailable();
    return {kind:'open-preservation',...evidence};
  },current=>{current.moveState={preservationProof};});
}
/** Read-only journal scope, not movement or restart authority. */
export async function assertApprovedRestoreSwitchProgress(...writer:MoveWriterScope):Promise<{
 readonly phase:ApprovedRestoreRecord['phase'];readonly install:RestoreInstallPlan;readonly progress:RestoreSwitchProgress|null
}>{
  const [root,lease,handle,permit]=writer,binding=exactMoveBinding(writer,false),chain=binding.chain;
  await assertApprovedRestoreJournalAuthority(root,lease,handle,permit);
  const record=await inspectJournal(root,lease,handle,true);
  if(exactMoveBinding(writer,false)!==binding||binding.chain!==chain)throw unavailable();
  if(!record.install||!['install-switching','preservation-open','install-moving','install-verified'].includes(record.phase)||
     Boolean(record.switchProgress)!==Boolean(binding.moveState)||(!binding.moveState&&writer[6]!==undefined))throw unavailable();
  return Object.freeze({phase:record.phase,install:record.install,progress:record.switchProgress});
}
/** Resolve the pre-open phase from the private binding, never caller state.
 * A recorded preservation requires the original exact proof. */
export async function assertApprovedRestoreMovementJournal(...writer:MoveWriterScope){
  const binding=exactMoveBinding(writer,false),chain=binding.chain,preOpen=binding.moveState===undefined;
  const scoped:MoveWriterScope=preOpen?[writer[0],writer[1],writer[2],writer[3],writer[4],writer[5],undefined]:writer;
  const result=await assertApprovedRestoreSwitchProgress(...scoped);
  if(exactMoveBinding(writer,false)!==binding||binding.chain!==chain||preOpen!==(result.phase==='install-switching')||preOpen!==(result.progress===null))throw unavailable();
  return result;
}
/** Durable per-root intent from the exact prepared proof. */
export async function beginApprovedRestoreRootMove(...args:[...MoveWriterScope,moveProof:unknown]):Promise<void>{
  const [root,lease,handle,permit,safetyProof,stageProof,preservationProof,moveProof]=args,writer=commonMoveScope(args);
  const binding=exactMoveBinding(writer,true),before=binding.chain.at(-1)!.record;
  if(!binding.moveState||binding.moveState.pendingMoveProof||!before.switchProgress||
     !['preservation-open','install-moving'].includes(before.phase)||before.switchProgress.moves.length>=6)throw unavailable();
  const proof=unusedEvidence(moveProof,writer);
  const {assertApprovedRestoreRootMoveIntent}=await import('./approved-restore-root-move.js');
  await appendMoveEvidence(writer,binding,before,proof,async()=>({kind:'begin-root-move',
    ...await assertApprovedRestoreRootMoveIntent(root,lease,permit,handle,safetyProof,stageProof,preservationProof,moveProof)}),
    current=>{current.moveState!.pendingMoveProof=moveProof;});
}
/** Structural journal evidence, not physical movement authority. */
export async function assertApprovedRestoreRootMoveIntentJournal(...args:[...MoveWriterScope,moveProof:unknown]):Promise<RestoreMoveIntentEvidence>{
  return (await assertApprovedRestorePendingMoveJournal(...args)).intent;
}
/** Intent, immutable install plan and progress from one complete journal read. */
export async function assertApprovedRestorePendingMoveJournal(...args:[...MoveWriterScope,moveProof:unknown]){
  const moveProof=args[7],writer=commonMoveScope(args);
  const binding=exactMoveBinding(writer,false),chain=binding.chain,read=await assertApprovedRestoreSwitchProgress(...writer);
  if(exactMoveBinding(writer,false)!==binding||binding.chain!==chain)throw unavailable();
  const last=read.progress?.moves.at(-1);
  if(!moveProof||!binding.moveState||binding.moveState.pendingMoveProof!==moveProof||read.phase!=='install-moving'||!last||last.result!==null||!read.progress)throw unavailable();
  return Object.freeze({install:read.install,progress:read.progress,intent:{hardenedRootIdentity:read.progress.hardenedRootIdentity,preservedRootIdentity:read.progress.preservedRootIdentity,
    action:last.action,root:last.root,source:last.source}});
}
/** Record only exact pending movement evidence from its one-use result proof. */
export async function recordApprovedRestoreRootMove(...args:[...MoveWriterScope,moveProof:unknown,resultProof:unknown]):Promise<void>{
  const [root,lease,handle,permit,safetyProof,stageProof,preservationProof,moveProof,resultProof]=args,writer=commonMoveScope(args);
  const binding=exactMoveBinding(writer,true),before=binding.chain.at(-1)!.record;
  if(!binding.moveState||binding.moveState.pendingMoveProof!==moveProof||!moveProof)throw unavailable();
  const proof=unusedEvidence(resultProof,writer);
  const {assertApprovedRestoreRootMoveResult}=await import('./approved-restore-root-move.js');
  await appendMoveEvidence(writer,binding,before,proof,async()=>({kind:'record-root-move',
    result:await assertApprovedRestoreRootMoveResult(root,lease,permit,handle,safetyProof,stageProof,preservationProof,moveProof,resultProof)}),
    current=>{delete current.moveState!.pendingMoveProof;});
}
/** Installed is not runtime ready. Only a genuine aggregate physical proof
 * may establish all six roots, retained old data, empty stage, pristine SDK
 * cache and synced parents. */
export async function recordApprovedRestoreInstalled(...args:[...MoveWriterScope,completionProof:unknown]):Promise<void>{
  const [root,lease,handle,permit,safetyProof,stageProof,preservationProof,completionProof]=args,writer=commonMoveScope(args);
  const binding=exactMoveBinding(writer,true),before=binding.chain.at(-1)!.record;
  if(!binding.moveState||binding.moveState.pendingMoveProof||before.phase!=='install-moving'||before.switchProgress?.moves.length!==6||
     before.switchProgress.moves.some(move=>move.result===null))throw unavailable();
  const proof=unusedEvidence(completionProof,writer);
  const {assertApprovedRestoreCompletedSwitch}=await import('./approved-restore-root-move.js');
  await appendMoveEvidence(writer,binding,before,proof,async()=>({kind:'verify-install',
    completion:await assertApprovedRestoreCompletedSwitch(root,lease,permit,handle,safetyProof,stageProof,preservationProof,completionProof)}),current=>{current.moveState!.completionProof=completionProof;});
}

/** Immutable install transcript only for the exact actual same operation and
 * its recorded aggregate proof. This does not reassert pristine cache after
 * enrollment and cannot authorize starting a container, binding a child or
 * retirement; those require their own positive physical continuation. */
export async function readApprovedInstalledRestoreTranscript(root:string,lease:ActualRuntimeLockLease,permit:unknown,handle:unknown,safetyProof:unknown,stageProof:unknown,preservationProof:unknown,completionProof:unknown){
  const writer=[root,lease,handle,permit,safetyProof,stageProof,preservationProof] as const,binding=exactMoveBinding(writer,false);
  if(!completionProof||binding.moveState?.completionProof!==completionProof||binding.moveState.pendingMoveProof||binding.busy||binding.chain.length!==22)throw unavailable();
  const handles:FileHandle[]=[];
  try{
    const fixed=await scope(root,lease,handles);
    await assertApprovedRestoreJournalAuthority(root,lease,handle,permit);
    await verifyBinding(root,lease,fixed,binding);
    const record=binding.chain.at(-1)!.record;
    if(record.phase!=='install-verified'||record.sequence!==21||record.installedData!=='verified-under-lock'||!record.switchProgress?.completion)throw unavailable();
    const records=binding.chain.map(entry=>structuredClone(entry.record));
    const transcriptHash=createHash('sha256');
    for(const entry of records)transcriptHash.update(encodeApprovedRestoreRecord(entry));
    return Object.freeze({records:Object.freeze(records),record:structuredClone(record),
      installedRecordHash:createHash('sha256').update(encodeApprovedRestoreRecord(record)).digest('hex'),transcriptHash:transcriptHash.digest('hex')});
  }finally{await closeRotationHandles(handles);}
}

/** Same installed transcript after the distinct restored child binds. No
 * ordinary stopped proof, new journal record, or disk-switch authority. */
export async function readApprovedInstalledRestoreTranscriptAfterBind(input:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown):Promise<readonly string[]>{
  const scopeInput=Object.freeze([...input]) as RestoreApiPrebindScope;
  const [root,lease,permit,handle,safety,stage,preservation,completion]=scopeInput;
  const writer:MoveWriterScope=[root,lease,handle,permit,safety,stage,preservation];
  const binding=exactMoveBinding(writer,true);
  if(!completion||binding.moveState?.completionProof!==completion||binding.chain.length!==22||binding.chain.at(-1)?.record.phase!=='install-verified')throw unavailable();
  const authority=await assertApprovedRestoreOperationAfterBind(scopeInput,prebind,controller);
  if(projectIntent(authority).reservationHash!==binding.reservationHash)throw unavailable();
  const handles:FileHandle[]=[];
  try{
    const fixed=await scope(root,lease,handles);
    await verifyBinding(root,lease,fixed,binding);
    const again=await assertApprovedRestoreOperationAfterBind(scopeInput,prebind,controller);
    if(again.reservation!==authority.reservation||again.pausedProof!==authority.pausedProof||again.selectedContinuity!==authority.selectedContinuity||
      projectIntent(again).reservationHash!==binding.reservationHash||exactMoveBinding(writer,true)!==binding)throw unavailable();
    await verifyBinding(root,lease,fixed,binding);
    return Object.freeze(binding.chain.map(entry=>encodeApprovedRestoreRecord(entry.record)));
  }catch(error){binding.poisoned=true;throw error;}
  finally{try{await closeRotationHandles(handles);}catch(error){binding.poisoned=true;throw error;}}
}
