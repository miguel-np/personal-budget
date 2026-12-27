import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open,readdir,realpath} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertApprovedOwnerMarker} from './maintenance-approved-owner-marker.mjs';
const fixedRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const unavailable=()=>Error('Exact retired restored child policy unavailable. Keep both gates fenced.');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u,hash=/^[a-f0-9]{64}$/u;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex'),equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const dirFields=['dev','ino','uid','gid','mode'],fileFields=[...dirFields,'nlink','size','mtimeNs','ctimeNs'];
const asIdentity=(s,names)=>Object.fromEntries(names.map(name=>[name,String(s[name])]));
function strict(input,names){if(!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).length!==names.length)throw unavailable();const fields=Object.getOwnPropertyDescriptors(input);if(!names.every(n=>Object.hasOwn(fields[n]??{},'value')))throw unavailable();return Object.fromEntries(names.map(n=>[n,fields[n].value]));}
export function parseRetiredRestoreAdmissionGrant(input){
  const g=strict(input,['version','kind','ownerBootId','operationId','freshApiBootId','retiredHistoryHash','policyHash','inventoryDigest','contextKey','movementContext','cacheLocalId']);
  if(g.version!==1||g.kind!=='retired-restore-admission'||[g.ownerBootId,g.operationId,g.freshApiBootId].some(v=>typeof v!=='string'||!uuid.test(v))||new Set([g.ownerBootId,g.operationId,g.freshApiBootId]).size!==3||[g.retiredHistoryHash,g.policyHash,g.inventoryDigest].some(v=>typeof v!=='string'||!hash.test(v)))throw unavailable();
  if(g.contextKey===null){if(g.movementContext!==null||g.cacheLocalId!==null)throw unavailable();}
  else if(typeof g.contextKey!=='string'||!hash.test(g.contextKey)||typeof g.movementContext!=='string'||!hash.test(g.movementContext)||g.contextKey===g.movementContext||typeof g.cacheLocalId!=='string'||!uuid.test(g.cacheLocalId))throw unavailable();
  return Object.freeze(g);
}
async function dir(path,expected){const info=await lstat(path,{bigint:true}),identity=asIdentity(info,dirFields);if(!info.isDirectory()||info.uid!==BigInt(process.getuid())||info.gid!==BigInt(process.getgid())||info.mode!==0o40700n||await realpath(path)!==path||expected&&!equal(identity,expected))throw unavailable();return identity;}
async function file(path,handles,expected){
  const info=await lstat(path,{bigint:true}),identity=asIdentity(info,fileFields);
  if(!info.isFile()||info.uid!==BigInt(process.getuid())||info.gid!==BigInt(process.getgid())||info.mode!==0o100600n||info.nlink!==1n||info.size<1n||info.size>128n*1024n||await realpath(path)!==path||expected&&!equal(identity,expected.identity))throw unavailable();
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);handles.push({handle,path,identity});
  if(!equal(asIdentity(await handle.stat({bigint:true}),fileFields),identity)||await realpath('/proc/self/fd/'+handle.fd)!==path)throw unavailable();
  const bytes=Buffer.alloc(Number(info.size));const {bytesRead}=await handle.read(bytes,0,bytes.length,0);if(bytesRead!==bytes.length||expected&&digest(bytes)!==expected.digest||!equal(asIdentity(await handle.stat({bigint:true}),fileFields),identity))throw unavailable();return bytes;
}
function fixedPaths(root,op){const local=join(root,'.local'),hardened=join(local,'hardened'),legacy=join(hardened,'actual-api'),state=join(hardened,'app-state'),cache=join(legacy,'sdk-cache-v1'),actual=join(hardened,'actual-server-data'),history=join(hardened,'.full-restore-history'),operation=join(history,op),preserved=join(operation,'preserved');return {local,hardened,legacy,state,cache,actual,history,operation,preserved};}
function canonicalJSON(bytes){const value=JSON.parse(bytes.toString('utf8'));if(!bytes.equals(Buffer.from(JSON.stringify(value)+'\n')))throw unavailable();return value;}
const historyPhases=['copy-sealed','relocation-intent','preservation-retained','active-retirement-intent','active-retired','retirement-sealed'];
async function readHistory(paths,grant,handles){
  const module=await import('./approved-restore-history-record.ts');let previous;
  for(const [i,phase] of historyPhases.entries()){
    const bytes=await file(join(paths.operation,String(i).padStart(2,'0')+'-'+phase+'.json'),handles),record=module.decodeApprovedRestoreHistoryRecord(bytes.toString('utf8'));
    if(record.phase!==phase||record.operationId!==grant.operationId||previous&&!equal(module.nextApprovedRestoreHistoryRecord(previous,phase),record))throw unavailable();
    if(i===5&&digest(bytes)!==grant.retiredHistoryHash)throw unavailable();previous=record;
  }return previous;
}
async function readCopies(paths,record,handles){
  const expected=record.copies.map(copy=>copy.destination.name),names=[...expected,...historyPhases.map((p,i)=>String(i).padStart(2,'0')+'-'+p+'.json'),'preserved'].sort();
  if(!equal((await readdir(paths.operation)).sort(),names))throw unavailable();
  const bytes=[];for(const copy of record.copies)bytes.push(await file(join(paths.operation,copy.destination.name),handles,copy.destination));return bytes;
}
async function verifyCurrentRoots(paths,record){
  await dir(paths.local);await dir(paths.hardened,record.hardenedRootIdentity);await dir(paths.history,record.historyRootIdentity);await dir(paths.operation,record.historyOperationIdentity);await dir(paths.preserved,record.preservedRootIdentity);
  await dir(paths.legacy,record.legacy);await dir(paths.state,record.appState);await dir(paths.cache,record.cache);
  const names={actual:'actual-server-data',appState:'app-state',legacy:'actual-api'};
  for(const [kind,name] of Object.entries(names))await dir(join(paths.preserved,name),record.preserved[kind].identity);
  if(!equal((await readdir(paths.preserved)).sort(),Object.values(names).sort()))throw unavailable();
}
async function verifyCopiedRecords(bytes,record,paths){
  const journal=await import('./approved-restore-journal-record.ts'),startup=await import('./approved-restore-startup-record.ts');
  const installed=journal.decodeApprovedRestoreRecord(bytes[21].toString('utf8')),ready=startup.decodeApprovedRestoreStartupRecord(bytes[26].toString('utf8'));
  if(installed.phase!=='install-verified'||digest(bytes[21])!==record.installedRecordHash||ready.phase!=='fenced-ready'||ready.operationId!==record.operationId||ready.freshApiBootId!==record.freshApiBootId||ready.inventoryHash!==record.inventoryHash||ready.contextKey!==record.contextKey||ready.movementContext!==record.movementContext||!equal(ready.cacheIdentity,record.cache))throw unavailable();
  await dir(paths.actual,installed.switchProgress?.completion?.live.actual.identity);
}
async function checkNoFence(hardened){if((await readdir(hardened)).some(name=>name==='.full-restore-journal'||name.startsWith('.full-restore-review-')||name.startsWith('.full-restore-preserved-')))throw unavailable();}
async function checkHeld(handles){for(const h of handles)if(!equal(asIdentity(await h.handle.stat({bigint:true}),fileFields),h.identity)||!equal(asIdentity(await lstat(h.path,{bigint:true}),fileFields),h.identity))throw unavailable();}
/** Local read-only retired evidence in a fixed canonical root. Parent has
 * already checked the complete retained archive pair/history under lease;
 * this child rechecks immutable history bytes, active policy and identities. */
async function readFixedRetiredPolicy(root,grant,handles){
  const paths=fixedPaths(root,grant.operationId);await checkNoFence(paths.hardened);
  const record=await readHistory(paths,grant,handles),copies=await readCopies(paths,record,handles);await verifyCurrentRoots(paths,record);await verifyCopiedRecords(copies,record,paths);
  const markerBytes=await file(join(paths.legacy,'.personal-budget-restored-sdk-cache.json'),handles),marker=canonicalJSON(markerBytes);
  if(digest(markerBytes)!==grant.policyHash||marker.retiredHistoryHash!==grant.retiredHistoryHash)throw unavailable();
  const {matchRestoreCachePolicy}=await import('./approved-restore-cache-policy.ts');
  const history={operationId:record.operationId,installedRecordHash:record.installedRecordHash,retiredHistoryHash:grant.retiredHistoryHash,imageId:record.imageId,platform:record.platform,legacy:record.legacy,appState:record.appState,cache:record.cache};
  if(matchRestoreCachePolicy({marker,history,legacy:record.legacy,appState:record.appState,cache:record.cache}).kind!=='restored-split')throw unavailable();
  await verifyCurrentRoots(paths,record);await checkNoFence(paths.hardened);await checkHeld(handles);return {record,marker,paths};
}
function requireChild(root,ownership,startup,g){
  if(process.platform!=='linux'||typeof process.getuid!=='function'||typeof process.getgid!=='function'||root!==fixedRoot||!process.connected||typeof process.send!=='function'||process.pid!==startup.childPid||process.ppid!==startup.parentPid||ownership.ownerBootId!==g.ownerBootId||ownership.bootId!==g.freshApiBootId||startup.ownerBootId!==g.ownerBootId||startup.operationId!==g.operationId||startup.freshApiBootId!==g.freshApiBootId||startup.inventoryDigest!==g.inventoryDigest)throw unavailable();
}
/** Distinct final child admission, not a startup, ordinary env or C1 bypass. */
export async function verifyRetiredRestoreAdmission(root,ownership,startup,input,readiness){
  const g=parseRetiredRestoreAdmissionGrant(input);requireChild(root,ownership,startup,g);
  if(!equal({contextKey:readiness.contextKey,movementContext:readiness.movementContext,inventoryDigest:readiness.inventoryDigest,cacheLocalId:readiness.cacheLocalId},{contextKey:g.contextKey,movementContext:g.movementContext,inventoryDigest:g.inventoryDigest,cacheLocalId:g.cacheLocalId}))throw unavailable();
  const owner=()=>assertApprovedOwnerMarker(root,g.ownerBootId,{imageId:startup.imageId,platform:startup.platform},ownership.privatePort),handles=[];
  try{await owner();const {record,marker,paths}=await readFixedRetiredPolicy(root,g,handles);
    if(record.ownerBootId!==g.ownerBootId||record.freshApiBootId!==g.freshApiBootId||record.inventoryHash!==g.inventoryDigest||record.contextKey!==g.contextKey||record.movementContext!==g.movementContext||record.installedRecordHash!==startup.installedRecordHash||!equal(record.cache,startup.cacheIdentity)||marker.imageId!==startup.imageId||marker.platform!==startup.platform)throw unavailable();
    const lock=canonicalJSON(await file(join(paths.hardened,'.runtime-operation.lock'),handles));if(lock.version!==1||lock.pid!==startup.parentPid)throw unavailable();
    await owner();await checkHeld(handles);await checkNoFence(paths.hardened);return g;
  }finally{await Promise.all(handles.map(h=>h.handle.close()));}
}

/** Later ordinary owned startup uses a distinct policy receipt bound to its
 * new owner/child; the historical operation's old boot is not reused. */
export function parseRestoredPolicyStartupGrant(input){
  const g=strict(input,['version','kind','ownerBootId','apiBootId','operationId','retiredHistoryHash','policyHash','imageId','platform','parentPid','childPid']);
  if(g.version!==1||g.kind!=='restored-cache-policy'||[g.ownerBootId,g.apiBootId,g.operationId].some(v=>typeof v!=='string'||!uuid.test(v))||new Set([g.ownerBootId,g.apiBootId,g.operationId]).size!==3||[g.retiredHistoryHash,g.policyHash].some(v=>typeof v!=='string'||!hash.test(v))||typeof g.imageId!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(g.imageId)||!['linux/amd64','linux/arm64'].includes(g.platform)||![g.parentPid,g.childPid].every(v=>Number.isSafeInteger(v)&&v>0)||g.parentPid===g.childPid)throw unavailable();
  return Object.freeze(g);
}
function requirePolicyChild(root,ownership,g){
  if(process.platform!=='linux'||typeof process.getuid!=='function'||typeof process.getgid!=='function'||root!==fixedRoot||!process.connected||typeof process.send!=='function'||process.pid!==g.childPid||process.ppid!==g.parentPid||ownership.ownerBootId!==g.ownerBootId||ownership.bootId!==g.apiBootId)throw unavailable();
}
export async function verifyRestoredPolicyStartup(root,ownership,input){
  const g=parseRestoredPolicyStartupGrant(input);requirePolicyChild(root,ownership,g);if(await realpath(root)!==root)throw unavailable();
  const owner=()=>assertApprovedOwnerMarker(root,g.ownerBootId,{imageId:g.imageId,platform:g.platform},ownership.privatePort),handles=[];
  try{await owner();const {marker,paths}=await readFixedRetiredPolicy(root,g,handles);if(marker.imageId!==g.imageId||marker.platform!==g.platform)throw unavailable();
    const lock=canonicalJSON(await file(join(paths.hardened,'.runtime-operation.lock'),handles));if(lock.version!==1||lock.pid!==g.parentPid)throw unavailable();
    await owner();await checkNoFence(paths.hardened);await checkHeld(handles);return g;
  }finally{await Promise.all(handles.map(h=>h.handle.close()));}
}
