import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {approvedRestoreHistoryFileNames,approvedRestoreHistoryRecordName,decodeApprovedRestoreHistoryRecord,encodeApprovedRestoreHistoryRecord,historyRecordHash,nextApprovedRestoreHistoryRecord,type ApprovedRestoreHistoryRecord} from './approved-restore-history-record.js';
import {decodeApprovedRestoreRecord} from './approved-restore-journal-record.js';
import {decodeApprovedRestoreStartupRecord,nextApprovedRestoreStartupRecord} from './approved-restore-startup-record.js';
import {cacheMarkerEvidence} from './restore-cache-enrollment-topology.js';
import {captureFixedRestoreRoots,directoryIdentity,openFixedRestoreRoots} from './restore-physical-roots.js';
import {closeRotationHandles,fdPath,listBoundedNames,metadata,openMaintenanceParents,openPrivateFile,privateDirectory,readPrivateBytes,verifyDirectory,verifyRotationScope,type PrivateDirectory} from './maintenance-rotation-files.js';
const unavailable=()=>Error('Unconfirmed restore history readback. Preserve all copies and old roots.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const phases=['copy-sealed','relocation-intent','preservation-retained','active-retirement-intent','active-retired','retirement-sealed'] as const;
async function readFile(parent:PrivateDirectory,name:string,handles:FileHandle[],max=256n*1024n){const file=await openPrivateFile(join(fdPath(parent.handle),name),max,handles),bytes=await readPrivateBytes(file);return {bytes,evidence:cacheMarkerEvidence(name,file.info,bytes)};}
async function readHistoryChain(op:PrivateDirectory,handles:FileHandle[]){
  const chain:ApprovedRestoreHistoryRecord[]=[];
  for(const [index,phase] of phases.entries()){
    const name=String(index).padStart(2,'0')+'-'+phase+'.json';if(!await metadata(join(fdPath(op.handle),name)))break;
    const bytes=(await readFile(op,name,handles)).bytes,record=decodeApprovedRestoreHistoryRecord(bytes.toString('utf8'));
    if(approvedRestoreHistoryRecordName(record)!==name||index>0&&!equal(record,nextApprovedRestoreHistoryRecord(chain[index-1],phase)))throw unavailable();chain.push(record);
  }
  if(!chain.length)throw unavailable();return chain;
}
function verifyInstalledCopies(record:ApprovedRestoreHistoryRecord,bytes:readonly Buffer[]){
  const installed=bytes.slice(0,22).map(b=>decodeApprovedRestoreRecord(b.toString('utf8'))),last=installed.at(-1)!;
  if(last.phase!=='install-verified'||last.operationId!==record.operationId||last.ownerBootId!==record.ownerBootId||last.apiBootId!==record.previousApiBootId||
    historyRecordHash(bytes[21]!)!==record.installedRecordHash||historyRecordHash(Buffer.concat(bytes.slice(0,22)))!==record.transcriptHash||!equal(last.switchProgress?.completion?.preserved,record.preserved)||last.selected.digest!==record.selectedDigest||last.safety?.digest!==record.safetyDigest)throw unavailable();
}
function verifyStartupCopies(bytes:readonly Buffer[]){
  const startup=bytes.slice(22,27).map(b=>decodeApprovedRestoreStartupRecord(b.toString('utf8'))),[plan,running,inventory,api,ready]=startup;
  if(!plan||!running||!inventory||!api||!ready||!running.mountIdentity||!inventory.inventoryHash||!inventory.previousBudget||!api.freshApiBootId||!ready.status)throw unavailable();
  if(!equal(running,nextApprovedRestoreStartupRecord(plan,{kind:'actual-started',mountIdentity:running.mountIdentity}))||!equal(inventory,nextApprovedRestoreStartupRecord(running,{kind:'inventory-observed',inventoryHash:inventory.inventoryHash,previousBudget:inventory.previousBudget}))||
    !equal(api,nextApprovedRestoreStartupRecord(inventory,{kind:'api-started',freshApiBootId:api.freshApiBootId}))||!equal(ready,nextApprovedRestoreStartupRecord(api,{kind:'fenced-ready',status:ready.status,contextKey:ready.contextKey,movementContext:ready.movementContext})))throw unavailable();
  return ready;
}
function verifyReadyCopy(record:ApprovedRestoreHistoryRecord,ready:ReturnType<typeof verifyStartupCopies>,bytes:readonly Buffer[]){
  if(ready.operationId!==record.operationId||ready.installedRecordHash!==record.installedRecordHash||ready.transcriptHash!==record.transcriptHash||ready.inventoryHash!==record.inventoryHash||ready.freshApiBootId!==record.freshApiBootId||ready.contextKey!==record.contextKey||ready.movementContext!==record.movementContext||
    ready.enrollmentIntentHash!==historyRecordHash(bytes[27]!)||ready.enrollmentCreatedHash!==historyRecordHash(bytes[28]!)||!equal(ready.cacheIdentity,record.cache))throw unavailable();
}
function verifyCanonicalCopies(record:ApprovedRestoreHistoryRecord,bytes:readonly Buffer[]){verifyInstalledCopies(record,bytes);verifyReadyCopy(record,verifyStartupCopies(bytes),bytes);}
/** Strict read-only operation history, no authority or permission to retire.
 * The phase, canonical copies, old root identities and all fixed entries are
 * independently checked. Unknown or partially copied history is refused. */
async function inspect(root:string,lease:unknown,operationId:string,pendingRelocation:boolean){
  const names=approvedRestoreHistoryFileNames(operationId),handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),hard=parents.hardened;
    const history=await privateDirectory(join(fdPath(hard.handle),'.full-restore-history'),join(hard.canonical,'.full-restore-history'),handles),op=await privateDirectory(join(fdPath(history.handle),operationId),join(history.canonical,operationId),handles);
    const chain=await readHistoryChain(op,handles),record=chain.at(-1)!;
    if(record.operationId!==operationId||!equal(directoryIdentity(hard.info),record.hardenedRootIdentity)||!equal(directoryIdentity(history.info),record.historyRootIdentity)||!equal(directoryIdentity(op.info),record.historyOperationIdentity))throw unavailable();
    const bytes:Buffer[]=[];
    for(const [i,name] of names.entries()){const copy=await readFile(op,name.destination,handles);if(!equal(copy.evidence,record.copies[i]?.destination))throw unavailable();bytes.push(copy.bytes);}
    verifyCanonicalCopies(record,bytes);
    const allowed=[...names.map(n=>n.destination),...chain.map(approvedRestoreHistoryRecordName)],preservedName='preserved',relocated=record.sequence>=2;
    let preserved:PrivateDirectory|undefined;
    if(pendingRelocation&&record.phase!=='relocation-intent')throw unavailable();
    if(relocated||pendingRelocation){preserved=await privateDirectory(join(fdPath(op.handle),preservedName),join(op.canonical,preservedName),handles);allowed.push(preservedName);
      if(!equal(directoryIdentity(preserved.info),record.preservedRootIdentity)||await metadata(join(fdPath(hard.handle),'.full-restore-preserved-'+operationId)))throw unavailable();
      const anchors=await openFixedRestoreRoots(preserved,handles),old=await captureFixedRestoreRoots(anchors,hard.info.dev);if(!equal(old.witness,record.preserved))throw unavailable();
      if(!equal(await listBoundedNames(preserved,4),['actual-api','actual-server-data','app-state']))throw unavailable();await verifyRotationScope(root,lease,parents,Object.values(anchors));
    }
    if(!equal(await listBoundedNames(op,40),allowed.sort()))throw unavailable();
    await verifyRotationScope(root,lease,parents,[history,op,...(preserved?[preserved]:[])]);
    return Object.freeze({record,retiredHistoryHash:historyRecordHash(encodeApprovedRestoreHistoryRecord(record)),records:Object.freeze(chain),copies:Object.freeze(bytes)});
  }finally{await closeRotationHandles(handles);}
}
export async function inspectApprovedRestoreHistory(root:string,lease:unknown,operationId:string){return inspect(root,lease,operationId,false);}
/** Read-only observation of the exact native move's pending result; actual
 * result capability independently required before recording it. */
export async function inspectRelocatedPendingRestoreHistory(root:string,lease:unknown,operationId:string){return inspect(root,lease,operationId,true);}
export async function readRetiredRestoreHistory(root:string,lease:unknown,operationId:string){
  const result=await inspectApprovedRestoreHistory(root,lease,operationId);if(result.record.phase!=='retirement-sealed')throw unavailable();return result;
}

/** Parent validates all prior sealed histories under its real lease. The child
 * independently binds the exact same names, directory identities and seals
 * before and after checking the active journal. No lease crosses the IPC. */
export async function priorRestoreHistoryDigest(hardened:string,current:string,parent?:{root:string;lease:unknown}){
  const path=join(hardened,'.full-restore-history'),handles:FileHandle[]=[];
  if(!await metadata(path))return null;
  try{
    const history=await privateDirectory(path,path,handles),names=await listBoundedNames(history,255);
    if(!names.length||names.includes(current))throw unavailable();
    const seals=[];
    for(const id of names){
      if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(id))throw unavailable();
      const files:FileHandle[]=[];
      try{
        const op=await privateDirectory(join(fdPath(history.handle),id),join(path,id),files);
        const seal=await readFile(op,'05-retirement-sealed.json',files);
        const record=decodeApprovedRestoreHistoryRecord(seal.bytes.toString('utf8'));
        if(record.operationId!==id||record.phase!=='retirement-sealed'||!equal(record.historyRootIdentity,directoryIdentity(history.info))||
          !equal(record.historyOperationIdentity,directoryIdentity(op.info)))throw unavailable();
        if(parent&&(await readRetiredRestoreHistory(parent.root,parent.lease,id)).retiredHistoryHash!==seal.evidence.digest)throw unavailable();
        await verifyDirectory(op);
        seals.push([id,seal.evidence.digest]);
      }finally{await closeRotationHandles(files);}
    }
    if(!equal(names,await listBoundedNames(history,255)))throw unavailable();
    await verifyDirectory(history);
    return historyRecordHash(JSON.stringify(seals));
  }finally{await closeRotationHandles(handles);}
}
