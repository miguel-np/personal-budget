import {createHash} from 'node:crypto';
import {z} from 'zod';

const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[a-f0-9]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const hash=z.string().regex(/^[a-f0-9]{64}$/u),decimal=z.string().regex(/^(?:0|[1-9][0-9]{0,30})$/u),positive=z.string().regex(/^[1-9][0-9]{0,30}$/u);
const identity=z.object({dev:decimal,ino:positive,uid:positive,gid:positive,mode:z.literal(String(0o40700))}).strict();
const fileIdentity=z.object({dev:decimal,ino:positive,uid:positive,gid:positive,mode:z.literal(String(0o100600)),nlink:z.literal('1'),size:positive,mtimeNs:decimal,ctimeNs:decimal}).strict();
const tree=z.object({identity,treeHash:hash,contentHash:hash}).strict();
const roots=z.object({actual:tree,appState:tree,legacy:tree}).strict();
const entry=z.object({name:z.string().regex(/^[a-z0-9.-]{1,128}$/u),identity:fileIdentity,digest:hash}).strict();
const copy=z.object({source:entry,destination:entry}).strict();
const base=z.object({operationId:uuid,ownerBootId:uuid,previousApiBootId:uuid,freshApiBootId:uuid,installedRecordHash:hash,transcriptHash:hash,inventoryHash:hash,
  selectedDigest:hash,safetyDigest:hash,imageId:z.string().regex(/^sha256:[a-f0-9]{64}$/u),platform:z.enum(['linux/amd64','linux/arm64']),
  contextKey:hash.nullable(),movementContext:hash.nullable(),
  hardenedRootIdentity:identity,historyRootIdentity:identity,historyOperationIdentity:identity,preservedRootIdentity:identity,stageRootIdentity:identity,
  legacy:identity,appState:identity,cache:identity,preserved:roots,fence:entry,copies:z.array(copy).length(29)}).strict();
const phases=['copy-sealed','relocation-intent','preservation-retained','active-retirement-intent','active-retired','retirement-sealed'] as const;
const record=base.extend({version:z.literal(1),kind:z.literal('approved-restore-history'),sequence:z.number().int().min(0).max(5),phase:z.enum(phases),previousHash:hash.nullable()}).strict();
export type ApprovedRestoreHistoryRecord=z.infer<typeof record>;
const unavailable=()=>Error('Unconfirmed restore history. Retain all files and preserve the ordinary operation fence.');
export const historyRecordHash=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
const installedNames=['00-intent','01-safety-planned','02-safety-prepared','03-safety-published','04-safety-verified','05-install-planned','06-install-staged','07-install-switching','08-preservation-open',...Array.from({length:12},(_,i)=>String(i+9).padStart(2,'0')+'-install-moving'),'21-install-verified'];
const startupSuffixes=['intent','actual-started','inventory-observed','api-started','fenced-ready'];
export function approvedRestoreHistoryFileNames(operationId:string){
  if(!uuid.safeParse(operationId).success)throw unavailable();
  return [...installedNames.map(name=>({source:name+'.json',destination:'install-'+name+'.json'})),...startupSuffixes.map((name,i)=>({source:'.full-restore-preserved-startup-'+operationId+'.'+name+'.json',destination:'startup-'+String(i).padStart(2,'0')+'-'+name+'.json'})),
    ...['intent','created'].map(name=>({source:'.full-restore-preserved-cache-'+operationId+'.'+name+'.json',destination:'cache-enrollment.'+name+'.json'}))];
}
function fixed(r:ApprovedRestoreHistoryRecord){
  if(new Set([r.operationId,r.ownerBootId,r.previousApiBootId,r.freshApiBootId]).size!==4||r.selectedDigest===r.safetyDigest||phases[r.sequence]!==r.phase||((r.previousHash===null)!==(r.sequence===0))||
    (r.contextKey===null)!==(r.movementContext===null)||r.contextKey!==null&&r.contextKey===r.movementContext||r.fence.name!=='.full-restore-preserved-retirement-'+r.operationId+'.intent.json')return false;
  const dirs=[r.hardenedRootIdentity,r.historyRootIdentity,r.historyOperationIdentity,r.preservedRootIdentity,r.stageRootIdentity,r.legacy,r.appState,r.cache,...Object.values(r.preserved).map(tree=>tree.identity)];
  if(new Set(dirs.map(d=>d.dev+':'+d.ino)).size!==dirs.length||dirs.some(d=>d.dev!==dirs[0]!.dev||d.uid!==dirs[0]!.uid||d.gid!==dirs[0]!.gid))return false;
  const expected=approvedRestoreHistoryFileNames(r.operationId),files=[r.fence,...r.copies.flatMap(c=>[c.source,c.destination])];
  if(new Set(files.map(f=>f.identity.dev+':'+f.identity.ino)).size!==files.length||files.some(f=>f.identity.dev!==dirs[0]!.dev||f.identity.uid!==dirs[0]!.uid||f.identity.gid!==dirs[0]!.gid))return false;
  return r.copies.every((c,i)=>c.source.name===expected[i]?.source&&c.destination.name===expected[i].destination&&c.source.digest===c.destination.digest&&c.source.identity.size===c.destination.identity.size);
}
function checked(input:unknown):ApprovedRestoreHistoryRecord{const parsed=record.safeParse(input);if(!parsed.success||!fixed(parsed.data))throw unavailable();return parsed.data;}
export function initialApprovedRestoreHistoryRecord(input:unknown):ApprovedRestoreHistoryRecord{
  const parsed=base.safeParse(input);if(!parsed.success)throw unavailable();return checked({...parsed.data,version:1,kind:'approved-restore-history',sequence:0,phase:'copy-sealed',previousHash:null});
}
export function nextApprovedRestoreHistoryRecord(previous:unknown,phase:ApprovedRestoreHistoryRecord['phase']):ApprovedRestoreHistoryRecord{
  const prior=checked(previous);if(phases[prior.sequence+1]!==phase)throw unavailable();
  return checked({...prior,phase,sequence:prior.sequence+1,previousHash:historyRecordHash(encodeApprovedRestoreHistoryRecord(prior))});
}
export function encodeApprovedRestoreHistoryRecord(input:unknown):string{return JSON.stringify(checked(input))+'\n';}
export function decodeApprovedRestoreHistoryRecord(bytes:string):ApprovedRestoreHistoryRecord{let value:unknown;try{value=JSON.parse(bytes);}catch{throw unavailable();}const parsed=checked(value);if(encodeApprovedRestoreHistoryRecord(parsed)!==bytes)throw unavailable();return parsed;}
export function approvedRestoreHistoryRecordName(input:ApprovedRestoreHistoryRecord):string{return String(input.sequence).padStart(2,'0')+'-'+input.phase+'.json';}
