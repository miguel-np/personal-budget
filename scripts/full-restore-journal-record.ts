import { z } from 'zod';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';

export const restoreOperationId=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const decimal=z.string().regex(/^(?:0|[1-9][0-9]{0,30})$/u);
const timestamp=z.string().regex(/^-?(?:0|[1-9][0-9]{0,30})$/u);
export const restoreArchiveName=z.string().refine(isCanonicalBackupArchiveName);
const identity=z.object({dev:decimal,ino:decimal,uid:decimal,gid:decimal,mode:decimal,nlink:z.literal('1'),size:decimal,mtimeNs:timestamp,ctimeNs:timestamp}).strict()
  .refine(x=>BigInt(x.ino)>0n&&BigInt(x.size)>0n&&(BigInt(x.mode)&0o170777n)===0o100600n);
const archiveEvidence=z.object({archiveName:restoreArchiveName,digest:hash,manifestHash:hash,archive:identity,sidecar:identity,key:identity,contextFile:identity,
  contextHash:hash,bootId:restoreOperationId,imageId:z.string().regex(/^sha256:[a-f0-9]{64}$/u),platform:z.enum(['linux/amd64','linux/arm64'])}).strict()
  .refine(x=>x.key.size==='32'&&BigInt(x.sidecar.size)<=4096n);

const phases=['intent','safety-archiving','safety-published','safety-verified','source-verified','installing','installed'] as const;
const recordSchema=z.object({
  version:z.literal(1),kind:z.literal('restore-full'),authority:z.literal('synthetic-fixture-only'),
  sequence:z.number().int().min(0).max(7),operationId:restoreOperationId,phase:z.enum([...phases,'uncertain']),
  selected:archiveEvidence,safetyName:restoreArchiveName.nullable(),
  publication:z.object({archiveName:restoreArchiveName,digest:hash,sizeBytes:z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).strict().nullable(),
  safety:archiveEvidence.nullable(),
  restoredData:z.enum(['not_started','unknown','synthetic_staged_verified']),runtime:z.literal('not_started'),
}).strict();
export type RestoreJournalRecord=z.infer<typeof recordSchema>;
export type RestoreArchiveEvidence=z.infer<typeof archiveEvidence>;
export const sameEvidence=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export const journalUnavailable=()=>Error('Full restore journal unavailable. Preserve existing files; no retry or live restoration is authorized.');

function distinctSafety(selected:RestoreArchiveEvidence,safety:RestoreArchiveEvidence):boolean{
  return selected.archiveName!==safety.archiveName&&selected.digest!==safety.digest&&
    selected.imageId===safety.imageId&&selected.platform===safety.platform&&selected.bootId===safety.bootId&&selected.contextHash===safety.contextHash&&
    sameEvidence(selected.key,safety.key)&&sameEvidence(selected.contextFile,safety.contextFile);
}
function bindingConsistent(record:RestoreJournalRecord):boolean{
  return record.operationId!==record.selected.bootId&&record.safetyName!==record.selected.archiveName&&
    (record.publication===null||record.publication.archiveName===record.safetyName&&record.publication.digest!==record.selected.digest)&&
    (record.safety===null||record.publication!==null&&record.safetyName===record.safety.archiveName&&
      record.publication.digest===record.safety.digest&&String(record.publication.sizeBytes)===record.safety.archive.size&&distinctSafety(record.selected,record.safety));
}
function earlySafetyConsistent(record:RestoreJournalRecord):boolean {
  if(record.restoredData!=='not_started'||record.safety!==null)return false;
  if(record.phase==='intent')return record.safetyName===null&&record.publication===null;
  if(record.phase==='safety-archiving')return record.safetyName!==null&&record.publication===null;
  return record.phase==='safety-published'&&record.publication!==null;
}
function consistent(record:RestoreJournalRecord):boolean {
  if(!bindingConsistent(record))return false;
  if(record.phase==='uncertain')return record.sequence>0&&record.restoredData!=='synthetic_staged_verified'&&
    (record.restoredData==='not_started'||record.safety!==null);
  if(phases[record.sequence]!==record.phase)return false;
  if(record.sequence<3)return earlySafetyConsistent(record);
  if(!record.safetyName||!record.publication||!record.safety)return false;
  if(record.phase==='installing')return record.restoredData==='unknown';
  if(record.phase==='installed')return record.restoredData==='synthetic_staged_verified';
  return record.restoredData==='not_started';
}
export function checkedRestoreRecord(value:unknown):RestoreJournalRecord{
  const result=recordSchema.safeParse(value);
  if(!result.success||!consistent(result.data))throw journalUnavailable();
  return result.data;
}
export function restoreRecordName(record:RestoreJournalRecord):string{return String(record.sequence).padStart(2,'0')+'-'+record.phase+'.json';}
export function encodeRestoreRecord(record:RestoreJournalRecord):string{return JSON.stringify(checkedRestoreRecord(record))+'\n';}
export function decodeRestoreRecord(bytes:string):RestoreJournalRecord{
  const record=checkedRestoreRecord(JSON.parse(bytes) as unknown);
  if(encodeRestoreRecord(record)!==bytes)throw journalUnavailable();
  return record;
}
function unchangedSafety(before:RestoreJournalRecord,after:RestoreJournalRecord):boolean {
  return after.safetyName===before.safetyName&&sameEvidence(after.publication,before.publication)&&sameEvidence(after.safety,before.safety);
}
export function validRestoreTransition(before:RestoreJournalRecord,after:RestoreJournalRecord):boolean{
  if(!consistent(before)||!consistent(after)||before.phase==='uncertain'||before.phase==='installed'||after.sequence!==before.sequence+1||
    after.operationId!==before.operationId||!sameEvidence(before.selected,after.selected))return false;
  if(after.phase==='uncertain')return unchangedSafety(before,after)&&after.restoredData===(before.restoredData==='not_started'?'not_started':'unknown');
  if(phases[after.sequence]!==after.phase)return false;
  if(after.phase==='safety-archiving')return before.phase==='intent';
  if(after.phase==='safety-published')return before.phase==='safety-archiving'&&after.safetyName===before.safetyName;
  if(after.phase==='safety-verified')return before.phase==='safety-published'&&after.safetyName===before.safetyName&&sameEvidence(after.publication,before.publication);
  return unchangedSafety(before,after);
}
export function initialRestoreRecord(operationId:string,selected:RestoreArchiveEvidence):RestoreJournalRecord{
  return checkedRestoreRecord({version:1,kind:'restore-full',authority:'synthetic-fixture-only',sequence:0,operationId,phase:'intent',
    selected,safetyName:null,publication:null,safety:null,restoredData:'not_started',runtime:'not_started'});
}
export function nextRestoreRecord(previous:RestoreJournalRecord,patch:Partial<Pick<RestoreJournalRecord,'phase'|'safetyName'|'publication'|'safety'|'restoredData'>>):RestoreJournalRecord{
  const next=checkedRestoreRecord({...previous,...patch,sequence:previous.sequence+1});
  if(!validRestoreTransition(previous,next))throw journalUnavailable();
  return next;
}
