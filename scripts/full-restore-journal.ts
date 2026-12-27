import type { BigIntStats } from 'node:fs';
import { mkdir, realpath, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { assertDurableBackupPair, retireDurableBackupStage } from './backup-durable-publication.js';
import { assertSyntheticRestoreArchivePair, prepareSyntheticFullRestorePreview, readSyntheticRestoreArchiveEvidence, rehearseSyntheticFullRestoreInstallation } from './full-restore-preflight.js';
import { closeRotationHandles, fdPath, listBoundedNames, metadata, openMaintenanceParents, openPrivateFile, privateDirectory, readPrivateBytes,
  sameFile, sameIdentity, verifyPrivateFile, verifyRotationScope, writeExclusivePrivateFile, type MaintenanceParents, type PrivateDirectory, type PrivateFile } from './maintenance-rotation-files.js';
import { decodeRestoreRecord, encodeRestoreRecord, initialRestoreRecord, journalUnavailable, nextRestoreRecord, restoreArchiveName,
  restoreRecordName, sameEvidence, validRestoreTransition, type RestoreJournalRecord } from './full-restore-journal-record.js';

const journalName='.full-restore-journal',maxRecords=8,maxBytes=16_384n;
interface Scope {readonly root:PrivateDirectory;readonly parents:MaintenanceParents;readonly marker:PrivateFile;readonly journal:PrivateDirectory}
interface RecordIdentity {readonly name:string;readonly info:BigIntStats}
interface Chain {readonly record:RestoreJournalRecord;readonly records:readonly RecordIdentity[]}
interface Binding {
  readonly root:string;readonly lease:unknown;readonly directories:readonly BigIntStats[];selectedConfirmation:unknown;
  chain:Chain; safetyConfirmation?:unknown; busy:boolean; poisoned:boolean;
}
declare const journalBrand:unique symbol;
export interface SyntheticFullRestoreJournal {readonly [journalBrand]:true}
const bindings=new WeakMap<object,Binding>();
export type SyntheticRestoreJournalInspection={readonly kind:'absent'}|{readonly kind:'blocked'}|{readonly kind:'record';readonly record:RestoreJournalRecord};

async function fixture(root:string,lease:unknown,handles:FileHandle[]){
  if(process.platform!=='linux'||dirname(root)!==await realpath(tmpdir())||!/^pb-full-restore-preflight-[A-Za-z0-9]{6}$/u.test(basename(root)))throw journalUnavailable();
  const anchored=await privateDirectory(root,root,handles);
  const parents=await openMaintenanceParents(root,lease,handles);
  const marker=await openPrivateFile(join(fdPath(parents.hardened.handle),'.full-restore-preflight-fixture'),128n,handles);
  if((await readPrivateBytes(marker)).toString('utf8')!=='personal-budget-synthetic-full-restore-preflight-v1\n')throw journalUnavailable();
  await verifyRotationScope(root,lease,parents,[anchored]);await verifyPrivateFile(marker);
  return {root:anchored,parents,marker};
}
function pendingWorkspace(name:string):boolean{
  return name.startsWith('.backup-stage-')||name.startsWith('.backup-work-')||name.startsWith('.personal-budget-restore-stage-')||
    name.startsWith('.full-restore-review-')||name==='.runtime-owner-recovery.json';
}
async function assertNoPendingBackupWorkspace(parents:MaintenanceParents):Promise<void>{
  const handles:FileHandle[]=[];
  try{
    const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
    if((await listBoundedNames(backups,10_000)).some(pendingWorkspace)||
      (await listBoundedNames(parents.hardened,256)).some(pendingWorkspace))throw journalUnavailable();
  }finally{await closeRotationHandles(handles);}
}
async function scope(root:string,lease:unknown,handles:FileHandle[],create=false):Promise<Scope|null>{
  const fixed=await fixture(root,lease,handles);
  const parent=fixed.parents.hardened,path=join(fdPath(parent.handle),journalName);
  if(create){
    const names=await listBoundedNames(parent,256);
    if(names.some(name=>name===journalName||name.startsWith('.maintenance-journal')||name.startsWith('.maintenance-history')||name.startsWith('.full-restore-review-')))throw journalUnavailable();
    await assertNoPendingBackupWorkspace(fixed.parents);
    await mkdir(path,{mode:0o700});await parent.handle.sync();
  }else if(!await metadata(path))return null;
  const journal=await privateDirectory(path,join(parent.canonical,journalName),handles);
  return {...fixed,journal};
}
async function verifyScope(root:string,lease:unknown,fixed:Scope):Promise<void>{
  await verifyRotationScope(root,lease,fixed.parents,[fixed.root,fixed.journal]);await verifyPrivateFile(fixed.marker);
}
function identities(fixed:Scope):readonly BigIntStats[]{return [fixed.root.info,fixed.parents.local.info,fixed.parents.hardened.info,fixed.journal.info];}
async function checkRecords(fixed:Scope,records:readonly RecordIdentity[]):Promise<void>{
  const names=await listBoundedNames(fixed.journal,maxRecords);
  if(names.length!==records.length||names.some((name,index)=>name!==records[index]!.name))throw journalUnavailable();
  for(const entry of records){
    const current=await metadata(join(fdPath(fixed.journal.handle),entry.name));
    if(!current||!sameFile(current,entry.info))throw journalUnavailable();
  }
}
async function readChain(root:string,lease:unknown,fixed:Scope):Promise<Chain>{
  await verifyScope(root,lease,fixed);
  const names=await listBoundedNames(fixed.journal,maxRecords);
  if(!names.length||names.length>maxRecords)throw journalUnavailable();
  const records:RecordIdentity[]=[];let previous:RestoreJournalRecord|undefined;
  for(const name of names){
    if(!/^0[0-7]-(?:intent|safety-archiving|safety-published|safety-verified|source-verified|installing|installed|uncertain)\.json$/u.test(name))throw journalUnavailable();
    const handles:FileHandle[]=[];
    try{
      const file=await openPrivateFile(join(fdPath(fixed.journal.handle),name),maxBytes,handles);
      const record=decodeRestoreRecord((await readPrivateBytes(file)).toString('utf8'));
      if(restoreRecordName(record)!==name||(previous?!validRestoreTransition(previous,record):record.phase!=='intent'||record.sequence!==0))throw journalUnavailable();
      previous=record;records.push({name,info:file.info});
    }finally{await closeRotationHandles(handles);}
  }
  await checkRecords(fixed,records);await verifyScope(root,lease,fixed);
  if(!previous)throw journalUnavailable();
  return {record:previous,records};
}
async function append(root:string,lease:unknown,fixed:Scope,prior:readonly RecordIdentity[],record:RestoreJournalRecord):Promise<Chain>{
  const name=restoreRecordName(record),bytes=Buffer.from(encodeRestoreRecord(record));
  if(bytes.length>Number(maxBytes))throw journalUnavailable();
  await verifyScope(root,lease,fixed);await checkRecords(fixed,prior);
  // Exclusive canonical file. A crash/partial write leaves a blocked directory;
  // no writer resumes, overwrites or cleans unknown records.
  const info=await writeExclusivePrivateFile(join(fdPath(fixed.journal.handle),name),bytes);
  await fixed.journal.handle.sync();
  const records=[...prior,{name,info}];
  await checkRecords(fixed,records);await verifyScope(root,lease,fixed);
  return {record,records};
}
export async function inspectSyntheticRestoreJournal(root:string,lease:unknown):Promise<SyntheticRestoreJournalInspection>{
  const handles:FileHandle[]=[];
  try{
    const fixed=await scope(root,lease,handles);
    if(!fixed)return {kind:'absent'};
    return {kind:'record',record:(await readChain(root,lease,fixed)).record};
  }catch{return {kind:'blocked'};}
  finally{await closeRotationHandles(handles);}
}
export async function createSyntheticFullRestoreJournal(root:string,lease:unknown,operationId:string,selectedConfirmation:unknown):Promise<SyntheticFullRestoreJournal>{
  // Authentication occurs before creation of any journal directory.
  const selected=await readSyntheticRestoreArchiveEvidence(root,lease,selectedConfirmation);
  const record=initialRestoreRecord(operationId,selected),handles:FileHandle[]=[];
  try{
    const fixed=await scope(root,lease,handles,true);
    if(!fixed)throw journalUnavailable();
    const chain=await append(root,lease,fixed,[],record);
    const handle=Object.freeze(Object.create(null)) as SyntheticFullRestoreJournal;
    bindings.set(handle,{root,lease,selectedConfirmation,chain,directories:identities(fixed),busy:false,poisoned:false});
    return handle;
  }finally{await closeRotationHandles(handles);}
}
function currentBinding(root:string,lease:unknown,handle:unknown):Binding{
  const binding=handle&&typeof handle==='object'?bindings.get(handle):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.busy||binding.poisoned)throw journalUnavailable();
  return binding;
}
async function verifyBinding(root:string,lease:unknown,fixed:Scope,binding:Binding):Promise<void>{
  if(identities(fixed).some((info,index)=>!sameIdentity(info,binding.directories[index]!)))throw journalUnavailable();
  const observed=await readChain(root,lease,fixed);
  if(!sameEvidence(observed.record,binding.chain.record)||observed.records.length!==binding.chain.records.length||
    observed.records.some((entry,index)=>!sameFile(entry.info,binding.chain.records[index]!.info)))throw journalUnavailable();
}
function uncertain(record:RestoreJournalRecord):RestoreJournalRecord{
  return nextRestoreRecord(record,{phase:'uncertain',restoredData:record.restoredData==='not_started'?'not_started':'unknown'});
}
async function transition(root:string,lease:unknown,handle:unknown,phase:RestoreJournalRecord['phase'],
  operation:(binding:Binding,fixed:Scope)=>Promise<RestoreJournalRecord>):Promise<void>{
  const binding=currentBinding(root,lease,handle);
  if(binding.chain.record.phase!==phase||phase==='installed'||phase==='uncertain')throw journalUnavailable();
  binding.busy=true;const handles:FileHandle[]=[];
  let fixed:Scope|null=null;
  try{
    fixed=await scope(root,lease,handles);
    if(!fixed)throw journalUnavailable();
    await verifyBinding(root,lease,fixed,binding);
    const next=await operation(binding,fixed);
    if(next.safety&&next.phase!=='uncertain')await assertSyntheticRestoreArchivePair(root,lease,binding.selectedConfirmation,binding.safetyConfirmation);
    binding.chain=await append(root,lease,fixed,binding.chain.records,next);
  }catch{
    binding.poisoned=true;
    // Only the exact unchanged chain may record uncertainty; partial or
    // replaced entries remain untouched, and this handle never retries.
    if(fixed)try{
      await verifyBinding(root,lease,fixed,binding);
      binding.chain=await append(root,lease,fixed,binding.chain.records,uncertain(binding.chain.record));
    }catch{/* preserve all existing evidence */}
    throw journalUnavailable();
  }finally{
    binding.busy=false;
    try{await closeRotationHandles(handles);}catch{binding.poisoned=true;throw journalUnavailable();}
  }
}
async function assertSelected(root:string,lease:unknown,binding:Binding):Promise<void>{
  const selected=await readSyntheticRestoreArchiveEvidence(root,lease,binding.selectedConfirmation);
  if(!sameEvidence(binding.chain.record.selected,selected))throw journalUnavailable();
}
async function assertSafety(root:string,lease:unknown,binding:Binding):Promise<void>{
  const safety=await readSyntheticRestoreArchiveEvidence(root,lease,binding.safetyConfirmation);
  if(!sameEvidence(binding.chain.record.safety,safety))throw journalUnavailable();
}
async function assertTargetAbsent(fixed:Scope,name:string):Promise<void>{
  const handles:FileHandle[]=[];
  try{
    const backups=await privateDirectory(join(fdPath(fixed.parents.hardened.handle),'backups'),join(fixed.parents.hardened.canonical,'backups'),handles);
    if(await metadata(join(fdPath(backups.handle),name))||await metadata(join(fdPath(backups.handle),name+'.sha256')))throw journalUnavailable();
  }finally{await closeRotationHandles(handles);}
}
export async function planSyntheticRestoreSafety(root:string,lease:unknown,handle:unknown,name:string):Promise<void>{
  if(!restoreArchiveName.safeParse(name).success)throw journalUnavailable();
  await transition(root,lease,handle,'intent',async(binding,fixed)=>{
    await assertNoPendingBackupWorkspace(fixed.parents);
    await assertSelected(root,lease,binding);await assertTargetAbsent(fixed,name);
    return nextRestoreRecord(binding.chain.record,{phase:'safety-archiving',safetyName:name});
  });
}
export async function recordSyntheticRestoreSafety(root:string,lease:unknown,handle:unknown,pair:unknown):Promise<void>{
  await transition(root,lease,handle,'safety-archiving',async binding=>{
    await assertSelected(root,lease,binding);
    const verified=await assertDurableBackupPair(root,lease,pair);
    if(verified.archiveName!==binding.chain.record.safetyName||verified.digest===binding.chain.record.selected.digest)throw journalUnavailable();
    const publication={archiveName:verified.archiveName,digest:verified.digest,sizeBytes:verified.sizeBytes};
    return nextRestoreRecord(binding.chain.record,{phase:'safety-published',publication});
  });
  // The immutable pair milestone must survive any subsequent stage retirement
  // or authentication failure. It is not yet a verified restore safety copy.
  await transition(root,lease,handle,'safety-published',async(binding,fixed)=>{
    await assertSelected(root,lease,binding);
    const verified=await assertDurableBackupPair(root,lease,pair);
    if(!sameEvidence(binding.chain.record.publication,{archiveName:verified.archiveName,digest:verified.digest,sizeBytes:verified.sizeBytes}))throw journalUnavailable();
    await retireDurableBackupStage(root,lease,verified);
    await assertNoPendingBackupWorkspace(fixed.parents);
    const {confirmation}=await prepareSyntheticFullRestorePreview(root,lease,verified.archiveName);
    const safety=await readSyntheticRestoreArchiveEvidence(root,lease,confirmation);
    if(safety.digest!==verified.digest||Number(safety.archive.size)!==verified.sizeBytes)throw journalUnavailable();
    const next=nextRestoreRecord(binding.chain.record,{phase:'safety-verified',safety});
    binding.safetyConfirmation=confirmation;
    return next;
  });
}
export async function reauthenticateSyntheticRestoreSource(root:string,lease:unknown,handle:unknown):Promise<void>{
  await transition(root,lease,handle,'safety-verified',async(binding,fixed)=>{
    await assertNoPendingBackupWorkspace(fixed.parents);
    await assertSafety(root,lease,binding);await assertSelected(root,lease,binding);
    return nextRestoreRecord(binding.chain.record,{phase:'source-verified'});
  });
}
export async function beginSyntheticRestoreInstallation(root:string,lease:unknown,handle:unknown):Promise<void>{
  await transition(root,lease,handle,'source-verified',async(binding,fixed)=>{
    await assertNoPendingBackupWorkspace(fixed.parents);
    await assertSafety(root,lease,binding);await assertSelected(root,lease,binding);
    return nextRestoreRecord(binding.chain.record,{phase:'installing',restoredData:'unknown'});
  });
}
export async function recordSyntheticRestoreInstallation(root:string,lease:unknown,handle:unknown):Promise<void>{
  await transition(root,lease,handle,'installing',async(binding,fixed)=>{
    await assertNoPendingBackupWorkspace(fixed.parents);
    await assertSafety(root,lease,binding);
    const witness=await rehearseSyntheticFullRestoreInstallation(root,lease,binding.selectedConfirmation);
    if(witness.scope!=='synthetic_private_staging_only'||witness.actualBytes!=='verified'||witness.applicationState!=='verified'||witness.previousSyntheticState!=='preserved')throw journalUnavailable();
    await assertSafety(root,lease,binding);
    // The original review token was consumed by the rehearsal. Reopen only
    // the same privately bound name, with fresh authentication and exact
    // original identities, after the last safety archive check.
    const {confirmation}=await prepareSyntheticFullRestorePreview(root,lease,binding.chain.record.selected.archiveName);
    const selected=await readSyntheticRestoreArchiveEvidence(root,lease,confirmation);
    if(!sameEvidence(binding.chain.record.selected,selected))throw journalUnavailable();
    binding.selectedConfirmation=confirmation;
    await assertNoPendingBackupWorkspace(fixed.parents);
    return nextRestoreRecord(binding.chain.record,{phase:'installed',restoredData:'synthetic_staged_verified'});
  });
}
/** A terminal failed/unknown outcome never authorizes recovery or repeat. */
export async function markSyntheticRestoreUncertain(root:string,lease:unknown,handle:unknown):Promise<void>{
  const binding=currentBinding(root,lease,handle);
  await transition(root,lease,handle,binding.chain.record.phase,async current=>uncertain(current.chain.record));
}
// Restart and complete require a real supervised runtime/owner readiness
// proof. This fixture-only journal deliberately has no such issuing API.
