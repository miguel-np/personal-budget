import {Buffer} from 'node:buffer';
import type {BigIntStats} from 'node:fs';
import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {closeRotationHandles,fdPath,listBoundedNames,metadata,openPrivateFile,readPrivateBytes,sameFile,verifyDirectory,verifyRotationScope,type MaintenanceParents,type PrivateDirectory} from './maintenance-rotation-files.js';
import {approvedRestoreRecordName,encodeApprovedRestoreRecord,type ApprovedRestoreRecord} from './approved-restore-journal-record.js';

const maxRecords=23,maxBytes=16_384n;
const unavailable=()=>Error('Unconfirmed approved full-restore journal. Preserve all existing files; no retry is authorized.');
export interface RestoreJournalFileScope {readonly parents:MaintenanceParents;readonly journal:PrivateDirectory}
export interface RestoreJournalRecordIdentity {readonly record:ApprovedRestoreRecord;readonly info:BigIntStats}
export async function checkChain(root:string,lease:unknown,fixed:RestoreJournalFileScope,prior:readonly RestoreJournalRecordIdentity[]):Promise<void>{
  await verifyRotationScope(root,lease,fixed.parents,[fixed.journal]);
  const names=await listBoundedNames(fixed.journal,maxRecords);
  if(names.length!==prior.length||names.some((name,index)=>name!==approvedRestoreRecordName(prior[index]!.record)))throw unavailable();
  for(const entry of prior){
    const files:FileHandle[]=[];
    try{
      const path=join(fdPath(fixed.journal.handle),approvedRestoreRecordName(entry.record));
      const file=await openPrivateFile(path,maxBytes,files);
      if(!sameFile(entry.info,file.info)||!(await readPrivateBytes(file)).equals(Buffer.from(encodeApprovedRestoreRecord(entry.record))))throw unavailable();
    }finally{await closeRotationHandles(files);}
  }
  await verifyRotationScope(root,lease,fixed.parents,[fixed.journal]);
}

/** Final metadata read after a separately awaited live authority proof.
 * The entire chain bytes were read before that proof. Exact file metadata
 * (including ctime/mtime) prevents a same-byte rewrite from being accepted.
 * This is readback, not a new permission or cross-process filesystem CAS. */
export async function verifyJournalMetadata(fixed:RestoreJournalFileScope,prior:readonly RestoreJournalRecordIdentity[]):Promise<void>{
  const dirs=[fixed.parents.local,fixed.parents.hardened,fixed.journal];
  for(const anchor of dirs)await verifyDirectory(anchor);
  const names=await listBoundedNames(fixed.journal,maxRecords);
  if(names.length!==prior.length||names.some((name,index)=>name!==approvedRestoreRecordName(prior[index]!.record)))throw unavailable();
  for(const entry of prior){
    const info=await metadata(join(fdPath(fixed.journal.handle),approvedRestoreRecordName(entry.record)));
    if(!info||!sameFile(entry.info,info))throw unavailable();
  }
  for(const anchor of dirs)await verifyDirectory(anchor);
}
