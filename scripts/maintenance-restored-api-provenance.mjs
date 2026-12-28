import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open,readdir,realpath} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {assertApprovedOwnerMarker} from './maintenance-approved-owner-marker.mjs';
const fixedRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const unavailable=()=>Error('Restored owned API provenance unavailable. Keep both gates fenced.');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u,hash=/^[a-f0-9]{64}$/u,provider=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const decimal=/^(?:0|[1-9][0-9]{0,30})$/u,positive=/^[1-9][0-9]{0,30}$/u;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex'),equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const key=id=>digest('personal-budget:actual:'+id);
function fields(value,names){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||Reflect.ownKeys(value).length!==names.length)throw unavailable();
  const d=Object.getOwnPropertyDescriptors(value);if(!names.every(n=>Object.hasOwn(d[n]??{},'value')))throw unavailable();return Object.fromEntries(names.map(n=>[n,d[n].value]));
}
function array(value,max,exact){if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length>max||exact!==undefined&&value.length!==exact||Reflect.ownKeys(value).length!==value.length+1)throw unavailable();return Array.from({length:value.length},(_,i)=>{const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d||!Object.hasOwn(d,'value'))throw unavailable();return d.value;});}
const dirNames=['dev','ino','uid','gid','mode'];const fileNames=[...dirNames,'nlink','size','mtimeNs','ctimeNs'];
function directory(value){const d=fields(value,dirNames);if(![d.dev,d.uid,d.gid].every(x=>typeof x==='string'&&decimal.test(x))||typeof d.ino!=='string'||!positive.test(d.ino)||d.mode!==String(0o40700))throw unavailable();return Object.freeze(d);}
function file(value){const d=fields(value,fileNames);if(![d.dev,d.uid,d.gid,d.mtimeNs,d.ctimeNs].every(x=>typeof x==='string'&&decimal.test(x))||![d.ino,d.size].every(x=>typeof x==='string'&&positive.test(x))||d.mode!==String(0o100600)||d.nlink!=='1'||BigInt(d.size)>128n*1024n)throw unavailable();return Object.freeze(d);}
function evidence(value,name){const d=fields(value,['name','identity','digest']);if(d.name!==name||typeof d.digest!=='string'||!hash.test(d.digest))throw unavailable();return Object.freeze({...d,identity:file(d.identity)});}
function inventory(value){
  const rows=array(value,999).map(input=>{const r=fields(input,['fileId','groupId','name','deleted','encryptKeyId']);if(typeof r.fileId!=='string'||!provider.test(r.fileId)||typeof r.groupId!=='string'||!provider.test(r.groupId)||typeof r.name!=='string'||r.name.length<1||r.name.length>100||r.deleted!==false||r.encryptKeyId!==null&&(typeof r.encryptKeyId!=='string'||r.encryptKeyId.length<1||r.encryptKeyId.length>128))throw unavailable();return Object.freeze(r);});
  if(new Set(rows.map(r=>r.fileId)).size!==rows.length||new Set(rows.map(r=>r.groupId)).size!==rows.length||!equal(rows,rows.slice().sort((a,b)=>a.fileId.localeCompare(b.fileId))))throw unavailable();return Object.freeze(rows);
}
function markerNames(op){return ['intent','actual-started','inventory-observed'].map(p=>'.full-restore-preserved-startup-'+op+'.'+p+'.json').concat(['intent','created'].map(p=>'.full-restore-preserved-cache-'+op+'.'+p+'.json'));}
const journalNames=['00-intent.json','01-safety-planned.json','02-safety-prepared.json','03-safety-published.json','04-safety-verified.json','05-install-planned.json','06-install-staged.json','07-install-switching.json','08-preservation-open.json',...Array.from({length:12},(_,i)=>String(i+9).padStart(2,'0')+'-install-moving.json'),'21-install-verified.json'];
export const restoredJournalNames=Object.freeze(journalNames);
export function parseRestoredOwnedChildGrant(input){
  const g=fields(input,['version','kind','ownerBootId','operationId','previousApiBootId','freshApiBootId','previousContextKey','previousMovementContext','childPid','parentPid','installedRecordHash','enrollmentRecordHash','imageId','platform','cacheIdentity','inventoryDigest','inventory','probeDirectory','markers','journalRecords','lock','historyDigest']);
  if(g.historyDigest!==null&&(typeof g.historyDigest!=='string'||!hash.test(g.historyDigest)))throw unavailable();
  const ids=[g.ownerBootId,g.operationId,g.previousApiBootId,g.freshApiBootId];
  if(g.version!==1||g.kind!=='restored-sdk-startup'||ids.some(x=>typeof x!=='string'||!uuid.test(x))||new Set(ids).size!==4||[g.previousContextKey,g.previousMovementContext,g.installedRecordHash,g.enrollmentRecordHash,g.inventoryDigest].some(x=>typeof x!=='string'||!hash.test(x))||g.previousContextKey===g.previousMovementContext||g.installedRecordHash===g.enrollmentRecordHash)throw unavailable();
  if(![g.childPid,g.parentPid].every(x=>Number.isSafeInteger(x)&&x>0)||g.childPid===g.parentPid||typeof g.imageId!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(g.imageId)||!['linux/amd64','linux/arm64'].includes(g.platform)||typeof g.probeDirectory!=='string'||!/^\/.+\/pb-restored-inventory-probe-[A-Za-z0-9]{6}$/u.test(g.probeDirectory))throw unavailable();
  const rows=inventory(g.inventory);if(digest(JSON.stringify(rows))!==g.inventoryDigest)throw unavailable();
  return Object.freeze({...g,cacheIdentity:directory(g.cacheIdentity),inventory:rows,markers:Object.freeze(array(g.markers,5,5).map((v,i)=>evidence(v,markerNames(g.operationId)[i]))),journalRecords:Object.freeze(array(g.journalRecords,22,22).map((v,i)=>evidence(v,journalNames[i]))),lock:evidence(g.lock,'.runtime-operation.lock')});
}
function statIdentity(s){return Object.fromEntries(dirNames.map(n=>[n,String(s[n])]));}
function fullIdentity(s){return Object.fromEntries(fileNames.map(n=>[n,String(s[n])]));}
async function dir(path,expected){const info=await lstat(path,{bigint:true});if(!info.isDirectory()||info.uid!==BigInt(process.getuid())||info.gid!==BigInt(process.getgid())||info.mode!==0o40700n||await realpath(path)!==path||expected&&!equal(statIdentity(info),expected))throw unavailable();return statIdentity(info);}
async function heldFile(path,e,handles){
  const before=await lstat(path,{bigint:true});if(!before.isFile()||before.uid!==BigInt(process.getuid())||before.gid!==BigInt(process.getgid())||!equal(fullIdentity(before),e.identity)||await realpath(path)!==path)throw unavailable();
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);handles.push({handle,path,e});
  if(!equal(fullIdentity(await handle.stat({bigint:true})),e.identity)||await realpath('/proc/self/fd/'+handle.fd)!==path)throw unavailable();
  const bytes=Buffer.alloc(Number(before.size));const {bytesRead}=await handle.read(bytes,0,bytes.length,0);if(bytesRead!==bytes.length||digest(bytes)!==e.digest||!equal(fullIdentity(await handle.stat({bigint:true})),e.identity))throw unavailable();return bytes;
}
async function validateJournal(root,g,handles){
  const module=await import('./approved-restore-journal-record.ts'),records=[],bytes=[];const names=await readdir(root);
  if(!equal(names.sort(),journalNames.slice().sort()))throw unavailable();
  for(const entry of g.journalRecords){const b=await heldFile(join(root,entry.name),entry,handles);bytes.push(b);records.push(module.decodeApprovedRestoreRecord(b.toString('utf8')));}
  if(records.some((record,i)=>module.approvedRestoreRecordName(record)!==journalNames[i]||i>0&&!module.validApprovedRestoreTransition(records[i-1],record)))throw unavailable();
  const final=records.at(-1);if(final.phase!=='install-verified'||final.operationId!==g.operationId||final.ownerBootId!==g.ownerBootId||final.apiBootId!==g.previousApiBootId||final.contextKey!==g.previousContextKey||final.movementContextHash!==g.previousMovementContext||digest(bytes.at(-1))!==g.installedRecordHash)throw unavailable();
  return {final,transcriptHash:digest(Buffer.concat(bytes))};
}
function validateEnrollment(intentBytes,createdBytes,g,start){
  const intent=JSON.parse(intentBytes.toString('utf8')),created=JSON.parse(createdBytes.toString('utf8'));
  const common={version:1,kind:'approved-restore-cache-enrollment',operationId:g.operationId,ownerBootId:g.ownerBootId,previousApiBootId:g.previousApiBootId,installedRecordHash:g.installedRecordHash,cacheName:'sdk-cache-v1',legacyBefore:intent.legacyBefore};
  if(!intentBytes.equals(Buffer.from(JSON.stringify({...common,phase:'intent'})+'\n'))||!createdBytes.equals(Buffer.from(JSON.stringify({...common,phase:'created',intentHash:digest(intentBytes),cache:g.cacheIdentity,legacyAfter:created.legacyAfter})+'\n'))||digest(intentBytes)!==start.enrollmentIntentHash||digest(createdBytes)!==start.enrollmentCreatedHash||digest(createdBytes)!==g.enrollmentRecordHash)throw unavailable();
}
async function validateStartup(hardened,g,journal,handles){
  const module=await import('./approved-restore-startup-record.ts'),bytes=[];for(const e of g.markers)bytes.push(await heldFile(join(hardened,e.name),e,handles));
  const [start,actual,inventory]=bytes.slice(0,3).map(b=>module.decodeApprovedRestoreStartupRecord(b.toString('utf8')));
  if(start.phase!=='startup-planned'||start.operationId!==g.operationId||start.ownerBootId!==g.ownerBootId||start.previousApiBootId!==g.previousApiBootId||start.previousContextKey!==g.previousContextKey||start.previousMovementContext!==g.previousMovementContext||start.installedRecordHash!==g.installedRecordHash||start.transcriptHash!==journal.transcriptHash||start.imageId!==g.imageId||start.platform!==g.platform||!equal(start.cacheIdentity,g.cacheIdentity))throw unavailable();
  if(!equal(module.nextApprovedRestoreStartupRecord(start,{kind:'actual-started',mountIdentity:start.actualIdentity}),actual)||!equal(module.nextApprovedRestoreStartupRecord(actual,{kind:'inventory-observed',inventoryHash:g.inventoryDigest,previousBudget:g.inventory.some(row=>key(row.fileId)===g.previousContextKey)?'present':'absent'}),inventory))throw unavailable();
  validateEnrollment(bytes[3],bytes[4],g,start);return start;
}
async function validateLock(hardened,g,handles){const bytes=await heldFile(join(hardened,g.lock.name),g.lock,handles),lock=fields(JSON.parse(bytes.toString('utf8')),['version','pid','createdAt']);if(lock.version!==1||lock.pid!==g.parentPid||typeof lock.createdAt!=='string'||new Date(lock.createdAt).toISOString()!==lock.createdAt||!bytes.equals(Buffer.from(JSON.stringify(lock)+'\n')))throw unavailable();}
async function requireChild(root,ownership,g){
  if(process.platform!=='linux'||typeof process.getuid!=='function'||typeof process.getgid!=='function'||root!==fixedRoot||await realpath(root)!==root||!process.connected||typeof process.send!=='function'||process.pid!==g.childPid||process.ppid!==g.parentPid||ownership.ownerBootId!==g.ownerBootId||ownership.bootId!==g.freshApiBootId)throw unavailable();
}
function fixedPaths(root){const local=join(root,'.local'),hardened=join(local,'hardened'),legacy=join(hardened,'actual-api'),state=join(hardened,'app-state'),actual=join(hardened,'actual-server-data'),cache=join(legacy,'sdk-cache-v1'),journal=join(hardened,'.full-restore-journal');return {hardened,legacy,state,cache,journal,roots:[local,hardened,legacy,state,actual,journal]};}
async function checkFixedNames(hardened,g){
  const expected=['.full-restore-journal','.full-restore-review-'+g.operationId,'.full-restore-preserved-'+g.operationId,...markerNames(g.operationId)];
  if(g.historyDigest!==null){
    const {priorRestoreHistoryDigest}=await import('./approved-restore-history-readback.ts');
    if(await priorRestoreHistoryDigest(hardened,g.operationId)!==g.historyDigest)throw unavailable();
    expected.push('.full-restore-history');
  }
  if(!equal((await readdir(hardened)).filter(n=>n.startsWith('.full-restore-')).sort(),expected.sort()))throw unavailable();
}
async function checkEmpty(path,identity){await dir(path,identity);if((await readdir(path)).length)throw unavailable();}
async function verifyProbe(paths,g){if(dirname(g.probeDirectory)!==await realpath(tmpdir())||[paths.cache,paths.legacy,paths.state].includes(g.probeDirectory))throw unavailable();await checkEmpty(g.probeDirectory);}
async function checkHeld(handles){for(const h of handles)if(!equal(fullIdentity(await h.handle.stat({bigint:true})),h.e.identity)||!equal(fullIdentity(await lstat(h.path,{bigint:true})),h.e.identity))throw unavailable();}
/** Local actual child proof: fixed checkout, inherited kernel FD, parent IPC,
 * exact installed transcript and startup/cache/lock bytes. No env bypass. */
export async function verifyRestoredOwnedChildProvenance(root,ownership,input){
  const g=parseRestoredOwnedChildGrant(input);await requireChild(root,ownership,g);const owner=()=>assertApprovedOwnerMarker(root,g.ownerBootId,{imageId:g.imageId,platform:g.platform},ownership.privatePort);
  await owner();const paths=fixedPaths(root),handles=[];
  try{
    await checkFixedNames(paths.hardened,g);const initial=await Promise.all(paths.roots.map(path=>dir(path)));
    await checkEmpty(paths.cache,g.cacheIdentity);await verifyProbe(paths,g);
    const data=await validateJournal(paths.journal,g,handles),startup=await validateStartup(paths.hardened,g,data,handles);await validateLock(paths.hardened,g,handles);
    if(!equal(initial[4],startup.actualIdentity)||!equal(initial[2],data.final.switchProgress?.completion?.live.legacy.identity)||!equal(initial[3],data.final.switchProgress?.completion?.live.appState.identity))throw unavailable();
    await owner();await checkHeld(handles);await checkFixedNames(paths.hardened,g);
    if(!equal(initial,await Promise.all(paths.roots.map(path=>dir(path)))))throw unavailable();await checkEmpty(paths.cache,g.cacheIdentity);return g;
  }finally{await Promise.all(handles.map(h=>h.handle.close()));}
}
