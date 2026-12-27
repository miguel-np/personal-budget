import { createHash } from 'node:crypto';
import { z } from 'zod';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';
import { checksumSidecarContents } from './backup-restore.js';

// Pure record grammar only. A complete record does not attest a genuine live
// owner, complete protected graph, authenticated archive or physical removal.
const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const hash=z.string().regex(/^[0-9a-f]{64}$/u);
const decimal=z.string().regex(/^(?:0|[1-9][0-9]{0,30})$/u);
const positive=z.string().regex(/^[1-9][0-9]{0,30}$/u);
const image=z.string().regex(/^sha256:[0-9a-f]{64}$/u);
const platform=z.enum(['linux/amd64','linux/arm64']);
const archiveName=z.string().refine(isCanonicalBackupArchiveName);
const date=z.string().refine(value=>{const time=Date.parse(value);return Number.isFinite(time)&&time>=0&&new Date(time).toISOString()===value;});
const directory=z.object({dev:decimal,ino:positive,uid:decimal,gid:decimal,mode:z.literal(String(0o40700))}).strict();
const file=directory.extend({mode:z.literal(String(0o100600)),nlink:z.literal('1'),size:positive,mtimeNs:decimal,ctimeNs:decimal}).strict();
const archive=file.refine(value=>BigInt(value.size)<=BigInt(Number.MAX_SAFE_INTEGER));
const pair=z.object({archiveName,createdAt:date,digest:hash,manifestHash:hash,archive,sidecar:z.object({identity:file,digest:hash}).strict()}).strict();
const maintenanceReference=z.object({operationId:uuid,chainDigest:hash,archiveName,digest:hash,manifestHash:hash,imageId:image,platform}).strict();
const restoreReference=z.object({operationId:uuid,historyHash:hash,kind:z.enum(['selected','mandatory-safety']),archiveName,digest:hash,manifestHash:hash,imageId:image,platform}).strict();
const graph=z.object({scope:z.literal('retired-no-active-pending'),scopeDigest:hash,inventoryDigest:hash,
  maintenance:z.array(maintenanceReference).min(1).max(128),restores:z.array(restoreReference).max(512)}).strict();
const intent=z.object({operationId:uuid,ownerBootId:uuid,apiBootId:uuid,contextKey:hash,movementContextHash:hash,imageId:image,platform,
  reviewedAt:date,policy:z.object({kind:z.literal('automatic-15-days'),version:z.literal(1),digest:hash}).strict(),
  hardenedRoot:directory,backupDirectory:directory,key:z.object({identity:file,digest:hash}).strict(),candidate:pair,survivor:pair,
  retiredOperationId:uuid,graph,evidenceHash:hash}).strict();
const stage=z.object({directory,archive:file,sidecar:file,sourceAbsent:z.literal(true),parentsSynced:z.literal(true)}).strict();
const phases=['intent','stage-intent','pair-staged','remove-intent','archive-removed','sidecar-removed','expiration-sealed'] as const;
const recordSchema=intent.extend({version:z.literal(1),kind:z.literal('backup-expiration'),sequence:z.number().int().min(0).max(6),
  phase:z.enum([...phases,'uncertain']),previousHash:hash.nullable(),stage:stage.nullable()}).strict();
const eventSchema=z.object({phase:z.enum(['stage-intent','pair-staged','remove-intent','archive-removed','sidecar-removed','expiration-sealed','uncertain']),
  evidenceHash:hash,stage:stage.optional()}).strict();
export type BackupExpirationRecord=z.infer<typeof recordSchema>;
const unavailable=()=>Error('Unconfirmed backup expiration record. Preserve all remaining archives; do not replay.');
const maxRecordBytes=256*1024;
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const identity=(value:{dev:string;ino:string})=>`${value.dev}:${value.ino}`;
function sortedUnique(values:readonly string[]):boolean{return values.every((value,index)=>index===0||values[index-1]!<value);}

function exactSidecar(value:z.infer<typeof pair>):boolean{
  const content=checksumSidecarContents(value.archiveName,value.digest);
  return value.sidecar.digest===sha(content)&&value.sidecar.identity.size===String(Buffer.byteLength(content));
}
function ageAndDistinct(r:BackupExpirationRecord):boolean{
  const reviewed=Date.parse(r.reviewedAt),candidate=Date.parse(r.candidate.createdAt),survivor=Date.parse(r.survivor.createdAt);
  return reviewed-candidate>=15*86_400_000&&survivor>=candidate&&survivor<=reviewed&&r.candidate.archiveName!==r.survivor.archiveName&&
    r.candidate.digest!==r.survivor.digest&&exactSidecar(r.candidate)&&exactSidecar(r.survivor);
}
function graphReferences(r:BackupExpirationRecord):boolean{
  const {maintenance,restores}=r.graph,candidate=r.candidate;
  if([...maintenance,...restores].some(ref=>ref.operationId===r.operationId))return false;
  if(!sortedUnique(maintenance.map(ref=>ref.operationId))||!sortedUnique(restores.map(ref=>ref.operationId+':'+ref.kind)))return false;
  const matches=maintenance.filter(ref=>ref.archiveName===candidate.archiveName||ref.digest===candidate.digest);
  const retired=matches[0];
  if(matches.length!==1||!retired||retired.operationId!==r.retiredOperationId||retired.archiveName!==candidate.archiveName||retired.digest!==candidate.digest||
    retired.manifestHash!==candidate.manifestHash||retired.imageId!==r.imageId||retired.platform!==r.platform)return false;
  return !restores.some(ref=>ref.archiveName===candidate.archiveName||ref.digest===candidate.digest||maintenance.some(other=>other.operationId===ref.operationId))&&
    completeRestorePairs(restores)&&survivorReferencesMatch(r);
}
function completeRestorePairs(refs:readonly z.infer<typeof restoreReference>[]):boolean{
  if(refs.length%2!==0)return false;
  for(let i=0;i<refs.length;i+=2){
    const safety=refs[i]!,selected=refs[i+1]!;
    if(safety.kind!=='mandatory-safety'||selected.kind!=='selected'||safety.operationId!==selected.operationId||safety.historyHash!==selected.historyHash||
       safety.archiveName===selected.archiveName||safety.digest===selected.digest||safety.imageId!==selected.imageId||safety.platform!==selected.platform)return false;
  }
  return true;
}
function survivorReferencesMatch(r:BackupExpirationRecord):boolean{
  const survivor=r.survivor;
  return [...r.graph.maintenance,...r.graph.restores].filter(ref=>ref.archiveName===survivor.archiveName||ref.digest===survivor.digest)
    .every(ref=>ref.archiveName===survivor.archiveName&&ref.digest===survivor.digest&&ref.manifestHash===survivor.manifestHash&&ref.imageId===r.imageId&&ref.platform===r.platform);
}
function originalIdentities(r:BackupExpirationRecord):boolean{
  const identities=[r.hardenedRoot,r.backupDirectory,r.key.identity,r.candidate.archive,r.candidate.sidecar.identity,r.survivor.archive,r.survivor.sidecar.identity];
  if(new Set(identities.map(identity)).size!==identities.length||r.key.identity.size!=='32')return false;
  return identities.every(value=>value.dev===r.hardenedRoot.dev&&value.uid===r.hardenedRoot.uid&&value.gid===r.hardenedRoot.gid);
}
function sameMovedFile(original:z.infer<typeof file>,moved:z.infer<typeof file>):boolean{
  const {ctimeNs:oldTime,...old}=original,{ctimeNs:newTime,...current}=moved;
  return same(old,current)&&BigInt(newTime)>=BigInt(oldTime);
}
function stageMatches(r:BackupExpirationRecord):boolean{
  if(!r.stage)return r.sequence<2||r.phase==='uncertain'&&r.sequence===2;
  if(r.sequence<2||r.phase==='uncertain'&&r.sequence<3)return false;
  const {directory:staged,archive:stagedArchive,sidecar}=r.stage;
  const originals=[r.hardenedRoot,r.backupDirectory,r.key.identity,r.candidate.archive,r.candidate.sidecar.identity,r.survivor.archive,r.survivor.sidecar.identity];
  return staged.dev===r.hardenedRoot.dev&&staged.uid===r.hardenedRoot.uid&&staged.gid===r.hardenedRoot.gid&&
    !originals.some(value=>identity(value)===identity(staged))&&sameMovedFile(r.candidate.archive,stagedArchive)&&sameMovedFile(r.candidate.sidecar.identity,sidecar);
}
function consistentPhase(r:BackupExpirationRecord):boolean{
  if((r.previousHash===null)!==(r.sequence===0)||r.phase==='uncertain'&&r.sequence===0)return false;
  return (r.phase==='uncertain'||phases[r.sequence]===r.phase)&&stageMatches(r);
}
function checked(input:unknown):BackupExpirationRecord{
  const parsed=recordSchema.safeParse(input);
  if(!parsed.success)throw unavailable();const r=parsed.data;
  if(new Set([r.operationId,r.ownerBootId,r.apiBootId,r.retiredOperationId]).size!==4||r.contextKey===r.movementContextHash||
    !ageAndDistinct(r)||!graphReferences(r)||!originalIdentities(r)||!consistentPhase(r))throw unavailable();
  return r;
}
export function initialBackupExpirationRecord(input:unknown):BackupExpirationRecord{
  const parsed=intent.safeParse(input);if(!parsed.success)throw unavailable();
  return checked({...parsed.data,version:1,kind:'backup-expiration',sequence:0,phase:'intent',previousHash:null,stage:null});
}
export function encodeBackupExpirationRecord(input:unknown):string{const bytes=JSON.stringify(checked(input))+'\n';if(Buffer.byteLength(bytes)>maxRecordBytes)throw unavailable();return bytes;}
export function decodeBackupExpirationRecord(bytes:string):BackupExpirationRecord{
  if(Buffer.byteLength(bytes)>maxRecordBytes)throw unavailable();
  let value:unknown;try{value=JSON.parse(bytes);}catch{throw unavailable();}
  const record=checked(value);if(encodeBackupExpirationRecord(record)!==bytes)throw unavailable();return record;
}
export function backupExpirationRecordName(input:unknown):string{const record=checked(input);return String(record.sequence).padStart(2,'0')+'-'+record.phase+'.json';}
export function nextBackupExpirationRecord(previous:unknown,input:unknown):BackupExpirationRecord{
  const before=checked(previous),event=eventSchema.safeParse(input);
  if(!event.success||before.phase==='uncertain'||before.phase==='expiration-sealed')throw unavailable();
  const {phase,evidenceHash,stage:staged}=event.data;
  if((phase!=='uncertain'&&phases[before.sequence+1]!==phase)||evidenceHash===before.evidenceHash||(staged!==undefined)!==(phase==='pair-staged'))throw unavailable();
  return checked({...before,phase,evidenceHash,sequence:before.sequence+1,previousHash:sha(encodeBackupExpirationRecord(before)),stage:staged??before.stage});
}
function exactTransition(before:BackupExpirationRecord,after:BackupExpirationRecord):boolean{
  return same(after,nextBackupExpirationRecord(before,{phase:after.phase,evidenceHash:after.evidenceHash,...(after.phase==='pair-staged'?{stage:after.stage}:{})}));
}
/** An immutable transcript is knowledge of recorded progress, never a replay
 * permit. A caller must separately prove every physical result and live
 * owner, and no incomplete transcript authorizes automatic continuation. */
export function inspectBackupExpirationTranscript(bytes:readonly string[]){
  if(bytes.length<1||bytes.length>7)throw unavailable();
  const records=bytes.map(decodeBackupExpirationRecord),first=records[0]!,last=records.at(-1)!;
  if(first.phase!=='intent'||new Set(records.map(record=>record.evidenceHash)).size!==records.length||
    records.some((record,index)=>record.sequence!==index||index>0&&!exactTransition(records[index-1]!,record)))throw unavailable();
  return Object.freeze({state:last.phase==='expiration-sealed'?'sealed-record-only' as const:'incomplete-preserve' as const,
    transcriptHash:sha(bytes.join('')),resume:'never' as const,deletionAuthority:'not-issued' as const});
}
