import {createHash} from 'node:crypto';
import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from './approved-restore-api-prebind.js';
import {assertApprovedRestoreCacheEnrollment,type CacheEnrollmentScope} from './approved-restore-cache-enrollment.js';
import {readApprovedInstalledRestoreTranscript} from './approved-restore-journal.js';
import {assertApprovedRestoreOriginalStoppedContainer} from './approved-restore-root-move.js';
import {initialApprovedRestoreStartupRecord,type ApprovedRestoreStartupRecord} from './approved-restore-startup-record.js';

export type StartupTransitionScope=[...CacheEnrollmentScope,enrollmentProof:unknown];
export type StartupMarkerScope=[...StartupTransitionScope,startupTransitionProof:unknown];
declare const brand:unique symbol;
export interface ApprovedRestoreStartupTransition{readonly [brand]:true}
const unavailable=()=>Error('Exact approved restore startup not established. Keep gates fenced and preserve all roots and copies.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
interface Binding{readonly scope:StartupTransitionScope;readonly record:ApprovedRestoreStartupRecord;busy:boolean;failed:boolean}
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function bound(scope:StartupTransitionScope,proof:unknown):Binding{
  const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;
  if(!b||b.failed||b.busy||!b.scope.every((value,index)=>value===scope[index]))throw unavailable();return b;
}
async function current(scope:StartupTransitionScope):Promise<ApprovedRestoreStartupRecord>{
  const cache=await assertApprovedRestoreCacheEnrollment(...scope),[root,lease,permit,journal,safety,stage,preserved,completion]=scope;
  const transcript=await readApprovedInstalledRestoreTranscript(root,lease,permit,journal,safety,stage,preserved,completion);
  const record=transcript.record,containerId=await assertApprovedRestoreOriginalStoppedContainer(root,lease,permit,journal,safety,stage,preserved);
  if(!record.switchProgress?.completion||cache.installedRecordHash!==transcript.installedRecordHash||
    !equal(cache,await assertApprovedRestoreCacheEnrollment(...scope)))throw unavailable();
  return initialApprovedRestoreStartupRecord({operationId:record.operationId,ownerBootId:record.ownerBootId,previousApiBootId:record.apiBootId,
    previousContextKey:record.contextKey,previousMovementContext:record.movementContextHash,installedRecordHash:cache.installedRecordHash,transcriptHash:transcript.transcriptHash,
    enrollmentIntentHash:cache.enrollmentIntentHash,enrollmentCreatedHash:cache.enrollmentCreatedHash,containerId,imageId:record.imageId,platform:record.platform,
    actualIdentity:record.switchProgress.completion.live.actual.identity,cacheIdentity:cache.cache});
}
/** Before any startup journal marker or container effect. Brand only the real
 * stopped original owner, exact durable installed transcript and actual empty
 * enrolled SDK cache. No restart permission is returned. */
export async function prepareApprovedRestoreStartupTransition(...scope:StartupTransitionScope):Promise<ApprovedRestoreStartupTransition>{
  const enrollment=scope[8];if(!enrollment||typeof enrollment!=='object'||attempted.has(enrollment))throw unavailable();
  const record=await current(scope);if(attempted.has(enrollment))throw unavailable();attempted.add(enrollment);
  if(!equal(record,await current(scope)))throw unavailable();
  const proof=Object.freeze(Object.create(null)) as ApprovedRestoreStartupTransition;
  bindings.set(proof,{scope:Object.freeze([...scope]) as StartupTransitionScope,record,busy:false,failed:false});return proof;
}
export async function assertApprovedRestoreStartupTransition(...args:StartupMarkerScope):Promise<ApprovedRestoreStartupRecord>{
  const scope=args.slice(0,9) as StartupTransitionScope,b=bound(scope,args[9]);b.busy=true;
  try{if(!equal(b.record,await current(scope)))throw unavailable();return structuredClone(b.record);}
  catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}

/** Private receipt identity/readback for a later exact marker continuation.
 * Unlike the pre-marker assertion this does not assert workspace absence;
 * it is not restart permission and cannot exempt any marker by itself. */
export async function readApprovedRestoreStartupTransitionRecord(...args:StartupMarkerScope):Promise<ApprovedRestoreStartupRecord>{
  const scope=args.slice(0,9) as StartupTransitionScope,b=bound(scope,args[9]);
  const [root,lease,permit,journal,safety,stage,preserved,completion]=scope;
  const transcript=await readApprovedInstalledRestoreTranscript(root,lease,permit,journal,safety,stage,preserved,completion);
  if(transcript.installedRecordHash!==b.record.installedRecordHash||transcript.transcriptHash!==b.record.transcriptHash||
    await assertApprovedRestoreOriginalStoppedContainer(root,lease,permit,journal,safety,stage,preserved)!==b.record.containerId)throw unavailable();
  return structuredClone(b.record);
}

/** Same original receipt and exact installed transcript, without asserting
 * stopped state after the fixed start. Only an authenticated mounted
 * running continuation may use this read-only projection. */
export async function readApprovedRestoreStartupTransitionRecordAfterStart(...args:StartupMarkerScope):Promise<ApprovedRestoreStartupRecord>{
  const scope=args.slice(0,9) as StartupTransitionScope,b=bound(scope,args[9]);
  const transcript=await readApprovedInstalledRestoreTranscript(...scope.slice(0,8) as CacheEnrollmentScope);
  if(transcript.installedRecordHash!==b.record.installedRecordHash||transcript.transcriptHash!==b.record.transcriptHash)throw unavailable();
  return structuredClone(b.record);
}

/** After private fresh API bind, use only genuine new fenced authority and
 * the immutable original installed transcript. Never reassert old port refusal. */
export async function readApprovedRestoreStartupTransitionRecordAfterBind(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown):Promise<ApprovedRestoreStartupRecord>{
  const startup=scope.slice(0,9) as StartupTransitionScope,b=bound(startup,scope[9]);
  const {readApprovedInstalledRestoreTranscriptAfterBind}=await import('./approved-restore-journal.js');
  const records=await readApprovedInstalledRestoreTranscriptAfterBind(scope,prebind,controller);
  if(records.length!==22||createHash('sha256').update(records.at(-1)!).digest('hex')!==b.record.installedRecordHash||
     createHash('sha256').update(records.join('')).digest('hex')!==b.record.transcriptHash)throw unavailable();
  return structuredClone(b.record);
}
