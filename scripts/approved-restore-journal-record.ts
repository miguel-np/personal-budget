import { z } from 'zod';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';

const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const archiveName=z.string().refine(isCanonicalBackupArchiveName);
const size=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const source=z.object({name:archiveName,digest:hash,manifestHash:hash,sizeBytes:size}).strict();
const intent=z.object({
  operationId:uuid,ownerBootId:uuid,apiBootId:uuid,contextKey:hash,movementContextHash:hash,reservationHash:hash,
  imageId:z.string().regex(/^sha256:[a-f0-9]{64}$/u),platform:z.enum(['linux/amd64','linux/arm64']),selected:source,
}).strict();
const safety=z.object({name:archiveName,digest:hash.nullable(),manifestHash:hash.nullable(),sizeBytes:size.nullable()}).strict();
const decimal=z.string().regex(/^(?:0|[1-9][0-9]{0,30})$/u);
const positive=z.string().regex(/^[1-9][0-9]{0,30}$/u);
const directoryIdentity=z.object({dev:decimal,ino:positive,uid:positive,gid:positive,mode:z.literal(String(0o40700))}).strict();
const tree=z.object({identity:directoryIdentity,treeHash:hash,contentHash:hash}).strict();
const preservedRoots=z.object({actual:tree,appState:tree,legacy:tree}).strict();
const stagedRoots=preservedRoots.extend({rootIdentity:directoryIdentity}).strict();
const install=z.object({preserved:preservedRoots,stage:stagedRoots.nullable()}).strict();
export type RestorePreservedRoots=z.infer<typeof preservedRoots>;
export type RestoreStagedRoots=z.infer<typeof stagedRoots>;
export type RestoreInstallPlan=z.infer<typeof install>;
const action=z.enum(['preserve','install']);
const rootKind=z.enum(['actual','appState','legacy']);
const preservationOpen=z.object({hardenedRootIdentity:directoryIdentity,preservedRootIdentity:directoryIdentity}).strict();
const moveIntent=preservationOpen.extend({action,root:rootKind,source:tree}).strict();
const moveResult=z.object({destination:tree,sourceAbsent:z.literal(true),parentsSynced:z.literal(true)}).strict();
const moveEntry=z.object({action,root:rootKind,source:tree,result:moveResult.nullable()}).strict();
const completion=z.object({live:preservedRoots,preserved:preservedRoots,stageEmpty:z.literal(true),parentsSynced:z.literal(true),sdkCache:z.literal('pristine-confirmed')}).strict();
const switchProgress=preservationOpen.extend({moves:z.array(moveEntry).max(6),completion:completion.nullable()}).strict();
export type RestorePreservationOpenEvidence=z.infer<typeof preservationOpen>;
export type RestoreMoveIntentEvidence=z.infer<typeof moveIntent>;
export type RestoreMoveResultEvidence=z.infer<typeof moveResult>;
export type RestoreSwitchCompletionEvidence=z.infer<typeof completion>;
export type RestoreSwitchProgress=z.infer<typeof switchProgress>;
const moveOrder=[
  {action:'preserve',root:'actual'},{action:'preserve',root:'appState'},{action:'preserve',root:'legacy'},
  {action:'install',root:'actual'},{action:'install',root:'appState'},{action:'install',root:'legacy'},
] as const;
export const restoreMoveOrder=Object.freeze(moveOrder.map(entry=>Object.freeze(entry)));
const phases=['intent','safety-planned','safety-prepared','safety-published','safety-verified','install-planned','install-staged','install-switching'] as const;
const recordSchema=z.object({
  version:z.literal(1),kind:z.literal('restore-full'),authority:z.literal('approved-owner'),
  sequence:z.number().int().min(0).max(22),...intent.shape,
  phase:z.enum([...phases,'preservation-open','install-moving','install-verified','uncertain']),safety:safety.nullable(),
  safetyStatus:z.enum(['not-started','unknown','published-unverified','verified']),
  install:install.nullable(),switchProgress:switchProgress.nullable(),installedData:z.enum(['not-started','unknown','verified-under-lock']),runtime:z.literal('not-started'),
}).strict();
const eventSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('plan'),name:archiveName}).strict(),
  z.object({kind:z.literal('prepare'),digest:hash,manifestHash:hash}).strict(),
  z.object({kind:z.literal('publish'),name:archiveName,digest:hash,sizeBytes:size}).strict(),
  z.object({kind:z.literal('verify')}).strict(),
  z.object({kind:z.literal('plan-install'),preserved:preservedRoots}).strict(),
  z.object({kind:z.literal('record-staged'),stage:stagedRoots}).strict(),
  z.object({kind:z.literal('begin-switch')}).strict(),
  preservationOpen.extend({kind:z.literal('open-preservation')}).strict(),
  moveIntent.extend({kind:z.literal('begin-root-move')}).strict(),
  z.object({kind:z.literal('record-root-move'),result:moveResult}).strict(),
  z.object({kind:z.literal('verify-install'),completion}).strict(),
  z.object({kind:z.literal('uncertain')}).strict(),
]);
export type ApprovedRestoreRecord=z.infer<typeof recordSchema>;
export type ApprovedRestoreIntent=z.infer<typeof intent>;
const unavailable=()=>Error('Unconfirmed approved full-restore record. Preserve the journal and all copies.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

function consistentIdentity(record:ApprovedRestoreRecord):boolean {
  return new Set([record.operationId,record.ownerBootId,record.apiBootId]).size===3&&
    record.contextKey!==record.movementContextHash&&
    (!record.safety||record.safety.name!==record.selected.name&&record.safety.digest!==record.selected.digest);
}
function safetyShape(record:ApprovedRestoreRecord):'not-started'|'planned'|'prepared'|'published'|'invalid' {
  const value=record.safety;
  if(!value)return 'not-started';
  if(value.digest===null&&value.manifestHash===null&&value.sizeBytes===null)return 'planned';
  if(value.digest===null||value.manifestHash===null)return 'invalid';
  return value.sizeBytes===null?'prepared':'published';
}
function validStatus(record:ApprovedRestoreRecord):boolean {
  const shape=safetyShape(record);
  switch(record.safetyStatus){
    case 'not-started':return shape==='not-started';
    case 'unknown':return shape==='planned'||shape==='prepared';
    case 'published-unverified':
    case 'verified':return shape==='published';
  }
}
function rootsConsistent(value:RestoreInstallPlan):boolean {
  const {preserved,stage}=value;
  const identities=[preserved.actual.identity,preserved.appState.identity,preserved.legacy.identity];
  if(stage)identities.push(stage.rootIdentity,stage.actual.identity,stage.appState.identity,stage.legacy.identity);
  const first=identities[0]!;
  return new Set(identities.map(info=>info.dev+':'+info.ino)).size===identities.length&&
    identities.every(info=>info.dev===first.dev&&info.uid===first.uid&&info.gid===first.gid);
}
/** Normalize structural root witnesses to the canonical record order. This
 * performs no physical, permission or archive verification. */
export function canonicalApprovedRestoreInstallPlan(input:unknown):RestoreInstallPlan {
  const value=install.parse(input);
  if(!rootsConsistent(value))throw unavailable();
  return value;
}
function moveAnchorsConsistent(plan:RestoreInstallPlan,progress:RestoreSwitchProgress):boolean{
  if(!plan.stage)return false;
  const identities=[progress.hardenedRootIdentity,progress.preservedRootIdentity,plan.stage.rootIdentity,
    ...Object.values(plan.preserved).map(tree=>tree.identity),plan.stage.actual.identity,plan.stage.appState.identity,plan.stage.legacy.identity];
  const anchor=progress.hardenedRootIdentity;
  return new Set(identities.map(info=>info.dev+':'+info.ino)).size===identities.length&&
    identities.every(info=>info.dev===anchor.dev&&info.uid===anchor.uid&&info.gid===anchor.gid);
}
function moveMatchesPlan(plan:RestoreInstallPlan,entry:RestoreSwitchProgress['moves'][number],index:number):boolean{
  const expected=restoreMoveOrder[index];
  if(!expected||entry.action!==expected.action||entry.root!==expected.root||!plan.stage)return false;
  const source=entry.action==='preserve'?plan.preserved[entry.root]:plan.stage[entry.root];
  return equal(entry.source,source)&&(!entry.result||equal(entry.result.destination.identity,source.identity)&&entry.result.destination.contentHash===source.contentHash);
}
function completeMatchesMoves(progress:RestoreSwitchProgress):boolean {
  if(!progress.completion||progress.moves.length!==restoreMoveOrder.length)return false;
  const complete=progress.completion;
  return progress.moves.every(entry=>entry.result!==null&&
    equal(entry.result.destination,(entry.action==='preserve'?complete.preserved:complete.live)[entry.root]));
}
function progressMatchesPlan(plan:RestoreInstallPlan,progress:RestoreSwitchProgress):boolean{
  return Boolean(plan.stage&&moveAnchorsConsistent(plan,progress)&&
    !progress.moves.some((entry,index)=>!moveMatchesPlan(plan,entry,index)||entry.result===null&&index!==progress.moves.length-1)&&
    (!progress.completion||completeMatchesMoves(progress)));
}
/** Canonical structural projection for read-only topology evidence. This
 * cannot attest any physical move, fsync, owner or restoration authority. */
export function canonicalApprovedRestoreSwitchProgress(plan:RestoreInstallPlan,input:unknown):RestoreSwitchProgress {
  const exactPlan=canonicalApprovedRestoreInstallPlan(plan),value=switchProgress.parse(input);
  if(!progressMatchesPlan(exactPlan,value))throw unavailable();
  return value;
}
function consistentSwitchProgress(record:ApprovedRestoreRecord):boolean{
  const progress=record.switchProgress,plan=record.install;
  if(!progress||!plan||!progressMatchesPlan(plan,progress))return false;
  const count=progress.moves.length,completed=progress.moves.filter(entry=>entry.result!==null).length;
  if(progress.completion){
    return completeMatchesMoves(progress)&&record.installedData==='verified-under-lock'&&
      (record.phase==='install-verified'&&record.sequence===21||record.phase==='uncertain'&&record.sequence===22);
  }
  if(record.installedData!=='unknown')return false;
  const expected=8+count+completed;
  if(record.phase==='uncertain')return record.sequence===expected+1;
  return record.sequence===expected&&(count===0?record.phase==='preservation-open':record.phase==='install-moving');
}
function consistentInstall(record:ApprovedRestoreRecord):boolean {
  if(record.switchProgress)return record.safetyStatus==='verified'&&consistentSwitchProgress(record);
  if(!record.install)return record.installedData==='not-started'&&
    (record.phase==='uncertain'?record.sequence<=5:record.sequence<5);
  if(!rootsConsistent(record.install)||record.safetyStatus!=='verified')return false;
  if(record.phase==='uncertain'){
    return record.install.stage===null?record.sequence===6&&record.installedData==='not-started':
      record.installedData==='unknown'?record.sequence===8:record.sequence===7;
  }
  switch(record.phase){
    case 'install-planned':return record.install.stage===null&&record.installedData==='not-started';
    case 'install-staged':return record.install.stage!==null&&record.installedData==='not-started';
    case 'install-switching':return record.install.stage!==null&&record.installedData==='unknown';
    default:return false;
  }
}
function consistentPhase(record:ApprovedRestoreRecord):boolean {
  if(!validStatus(record)||!consistentInstall(record))return false;
  if(record.phase==='uncertain')return record.sequence>0;
  if(record.switchProgress)return record.safetyStatus==='verified';
  if(phases[record.sequence]!==record.phase)return false;
  switch(record.phase){
    case 'intent':return record.safetyStatus==='not-started';
    case 'safety-planned':return record.safetyStatus==='unknown'&&safetyShape(record)==='planned';
    case 'safety-prepared':return record.safetyStatus==='unknown'&&safetyShape(record)==='prepared';
    case 'safety-published':return record.safetyStatus==='published-unverified';
    case 'safety-verified':
    case 'install-planned':
    case 'install-staged':
    case 'install-switching':return record.safetyStatus==='verified';
  }
}
function checked(input:unknown):ApprovedRestoreRecord {
  const parsed=recordSchema.safeParse(input);
  if(!parsed.success||!consistentIdentity(parsed.data)||!consistentPhase(parsed.data))throw unavailable();
  return parsed.data;
}
/** Pure canonical grammar only. A record is never an owner/consent capability. */
export function initialApprovedRestoreRecord(input:unknown):ApprovedRestoreRecord {
  return checked({version:1,kind:'restore-full',authority:'approved-owner',sequence:0,...intent.parse(input),
    phase:'intent',safety:null,safetyStatus:'not-started',install:null,switchProgress:null,installedData:'not-started',runtime:'not-started'});
}
type Event=z.infer<typeof eventSchema>;
type InstallEvent=Extract<Event,{kind:'plan-install'|'record-staged'|'begin-switch'}>;
function patchInstall(before:ApprovedRestoreRecord,event:InstallEvent):Partial<ApprovedRestoreRecord>{
  switch(event.kind){
    case 'plan-install':
      if(before.phase!=='safety-verified')throw unavailable();
      return {phase:'install-planned',install:{preserved:event.preserved,stage:null}};
    case 'record-staged':
      if(before.phase!=='install-planned'||!before.install)throw unavailable();
      return {phase:'install-staged',install:{...before.install,stage:event.stage}};
    case 'begin-switch':
      if(before.phase!=='install-staged'||!before.install?.stage)throw unavailable();
      return {phase:'install-switching',installedData:'unknown'};
  }
}
type SwitchEvent=Extract<Event,{kind:'open-preservation'|'begin-root-move'|'record-root-move'|'verify-install'}>;
function patchMoveIntent(before:ApprovedRestoreRecord,event:Extract<SwitchEvent,{kind:'begin-root-move'}>):Partial<ApprovedRestoreRecord>{
  const progress=before.switchProgress;
  if(!progress||!['preservation-open','install-moving'].includes(before.phase)||progress.moves.at(-1)?.result===null||
     !equal(event.hardenedRootIdentity,progress.hardenedRootIdentity)||!equal(event.preservedRootIdentity,progress.preservedRootIdentity))throw unavailable();
  return {phase:'install-moving',switchProgress:{...progress,moves:[...progress.moves,{action:event.action,root:event.root,source:event.source,result:null}]}};
}
function patchSwitch(before:ApprovedRestoreRecord,event:SwitchEvent):Partial<ApprovedRestoreRecord>{
  const progress=before.switchProgress;
  switch(event.kind){
    case 'open-preservation':
      if(before.phase!=='install-switching'||progress)throw unavailable();
      return {phase:'preservation-open',switchProgress:{hardenedRootIdentity:event.hardenedRootIdentity,preservedRootIdentity:event.preservedRootIdentity,moves:[],completion:null}};
    case 'begin-root-move':return patchMoveIntent(before,event);
    case 'record-root-move':{
      const latest=progress?.moves.at(-1);
      if(before.phase!=='install-moving'||!progress||!latest||latest.result!==null)throw unavailable();
      return {phase:'install-moving',switchProgress:{...progress,moves:[...progress.moves.slice(0,-1),{...latest,result:event.result}]}};
    }
    case 'verify-install':
      if(before.phase!=='install-moving'||!progress||progress.moves.length!==restoreMoveOrder.length||progress.moves.some(entry=>entry.result===null))throw unavailable();
      return {phase:'install-verified',installedData:'verified-under-lock',switchProgress:{...progress,completion:event.completion}};
  }
}
function patchSafety(before:ApprovedRestoreRecord,event:Extract<Event,{kind:'plan'|'prepare'|'publish'|'verify'}>):Partial<ApprovedRestoreRecord> {
  const archive=before.safety;
  switch(event.kind){
    case 'plan':
      if(before.phase!=='intent')throw unavailable();
      return {phase:'safety-planned',safetyStatus:'unknown',safety:{name:event.name,digest:null,manifestHash:null,sizeBytes:null}};
    case 'prepare':
      if(before.phase!=='safety-planned'||!archive)throw unavailable();
      return {phase:'safety-prepared',safety:{...archive,digest:event.digest,manifestHash:event.manifestHash}};
    case 'publish':
      if(before.phase!=='safety-prepared'||!archive||event.name!==archive.name||event.digest!==archive.digest)throw unavailable();
      return {phase:'safety-published',safetyStatus:'published-unverified',safety:{...archive,sizeBytes:event.sizeBytes}};
    case 'verify':
      if(before.phase!=='safety-published')throw unavailable();
      return {phase:'safety-verified',safetyStatus:'verified'};
  }
}
function patch(before:ApprovedRestoreRecord,event:Event):Partial<ApprovedRestoreRecord> {
  switch(event.kind){
    case 'plan':
    case 'prepare':
    case 'publish':
    case 'verify':return patchSafety(before,event);
    case 'plan-install':
    case 'record-staged':
    case 'begin-switch':return patchInstall(before,event);
    case 'open-preservation':
    case 'begin-root-move':
    case 'record-root-move':
    case 'verify-install':return patchSwitch(before,event);
    case 'uncertain':return {phase:'uncertain'};
  }
}
export function nextApprovedRestoreRecord(previous:unknown,input:unknown):ApprovedRestoreRecord {
  const before=checked(previous);
  if(before.phase==='uncertain')throw unavailable();
  return checked({...before,...patch(before,eventSchema.parse(input)),sequence:before.sequence+1});
}
function inferSwitchEvent(after:ApprovedRestoreRecord):unknown{
  const progress=after.switchProgress;
  if(!progress)throw unavailable();
  const anchors={hardenedRootIdentity:progress.hardenedRootIdentity,preservedRootIdentity:progress.preservedRootIdentity};
  if(after.phase==='preservation-open')return {kind:'open-preservation',...anchors};
  if(after.phase==='install-verified')return {kind:'verify-install',completion:progress.completion};
  const move=progress.moves.at(-1);
  if(!move)throw unavailable();
  return move.result===null?{kind:'begin-root-move',...anchors,action:move.action,root:move.root,source:move.source}:{kind:'record-root-move',result:move.result};
}
function inferSafetyEvent(after:ApprovedRestoreRecord):unknown {
  switch(after.phase){
    case 'intent':throw unavailable();
    case 'safety-planned':return {kind:'plan',name:after.safety?.name};
    case 'safety-prepared':return {kind:'prepare',digest:after.safety?.digest,manifestHash:after.safety?.manifestHash};
    case 'safety-published':return {kind:'publish',name:after.safety?.name,digest:after.safety?.digest,sizeBytes:after.safety?.sizeBytes};
    case 'safety-verified':return {kind:'verify'};
    default:throw unavailable();
  }
}
function inferEvent(after:ApprovedRestoreRecord):unknown {
  switch(after.phase){
    case 'intent':
    case 'safety-planned':
    case 'safety-prepared':
    case 'safety-published':
    case 'safety-verified':return inferSafetyEvent(after);
    case 'install-planned':return {kind:'plan-install',preserved:after.install?.preserved};
    case 'install-staged':return {kind:'record-staged',stage:after.install?.stage};
    case 'install-switching':return {kind:'begin-switch'};
    case 'preservation-open':
    case 'install-moving':
    case 'install-verified':return inferSwitchEvent(after);
    case 'uncertain':return {kind:'uncertain'};
  }
}
export function validApprovedRestoreTransition(before:unknown,input:unknown):boolean {
  try {
    const after=checked(input);
    return equal(nextApprovedRestoreRecord(before,inferEvent(after)),after);
  }catch{return false;}
}
export function approvedRestoreRecordName(record:ApprovedRestoreRecord):string {
  const value=checked(record);
  return String(value.sequence).padStart(2,'0')+'-'+value.phase+'.json';
}
export function encodeApprovedRestoreRecord(record:ApprovedRestoreRecord):string{return JSON.stringify(checked(record))+'\n';}
export function decodeApprovedRestoreRecord(bytes:string):ApprovedRestoreRecord {
  const record=checked(JSON.parse(bytes) as unknown);
  if(encodeApprovedRestoreRecord(record)!==bytes)throw unavailable();
  return record;
}
