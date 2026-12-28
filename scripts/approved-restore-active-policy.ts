import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {readRetiredRestoreHistory} from './approved-restore-history-readback.js';
import {retiredRestorePolicyBytes,restoredSdkPolicyMarkerName} from './approved-restore-history-retirement.js';
import {matchRestoreCachePolicy} from './approved-restore-cache-policy.js';
import {historyRecordHash} from './approved-restore-history-record.js';
import {directoryIdentity,openFixedRestoreRoots} from './restore-physical-roots.js';
import {closeRotationHandles,fdPath,listBoundedNames,metadata,openMaintenanceParents,openPrivateFile,privateDirectory,readPrivateBytes,verifyRotationScope} from './maintenance-rotation-files.js';
const unavailable=()=>Error('Unconfirmed active restored SDK cache policy. Do not select or reuse a legacy cache.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const unresolved=['.full-restore-journal','.full-restore-review-','.personal-budget-restore-stage-','.backup-stage-','.backup-work-','.full-restore-preserved-'];
function parseMarker(raw:Buffer){let marker:unknown;try{marker=JSON.parse(raw.toString('utf8'));}catch{throw unavailable();}const operationId=(marker as {operationId?:unknown})?.operationId;if(typeof operationId!=='string'||!uuid.test(operationId))throw unavailable();return {marker,operationId};}
async function verifiedHistory(root:string,lease:unknown,names:readonly string[],operationId:string){
  if(!names.includes(operationId)||names.some(name=>!uuid.test(name)))throw unavailable();let selected:Awaited<ReturnType<typeof readRetiredRestoreHistory>>|undefined;
  for(const name of names){const read=await readRetiredRestoreHistory(root,lease,name);if(name===operationId)selected=read;}if(!selected)throw unavailable();return selected;
}
/** Normal owner under its actual live operation lease. No generic dataDir
 * override: only a complete canonical history and exact current active root
 * policy may select the separate SDK cache. Partial or unknown history fails. */
export async function readVerifiedRetiredRestorePolicy(root:string,lease:unknown){
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),hard=parents.hardened,legacyPath=join(fdPath(hard.handle),'actual-api'),historyPath=join(fdPath(hard.handle),'.full-restore-history');
    const historyInfo=await metadata(historyPath),legacyInfo=await metadata(legacyPath);
    async function clear(){if((await listBoundedNames(hard,256)).some(name=>unresolved.some(prefix=>name.startsWith(prefix))))throw unavailable();}
    await clear();
    const ordinary=()=>Object.freeze({policy:{kind:'ordinary-existing' as const},history:null,policyHash:null});
    if(!legacyInfo){if(historyInfo)throw unavailable();return ordinary();}
    const anchor=await privateDirectory(legacyPath,join(hard.canonical,'actual-api'),handles),markerPath=join(fdPath(anchor.handle),restoredSdkPolicyMarkerName),cachePath=join(fdPath(anchor.handle),'sdk-cache-v1');
    const markerInfo=await metadata(markerPath),cacheInfo=await metadata(cachePath);
    if(!markerInfo&&!cacheInfo&&!historyInfo){await verifyRotationScope(root,lease,parents,[anchor]);return ordinary();}
    if(!markerInfo||!cacheInfo||!historyInfo)throw unavailable();
    const anchors=await openFixedRestoreRoots(hard,handles),legacy=anchors.legacy;if(!equal(directoryIdentity(anchor.info),directoryIdentity(legacy.info)))throw unavailable();
    const file=await openPrivateFile(markerPath,16_384n,handles),raw=await readPrivateBytes(file),{marker,operationId}=parseMarker(raw);
    const history=await privateDirectory(historyPath,join(hard.canonical,'.full-restore-history'),handles),cache=await privateDirectory(cachePath,join(legacy.canonical,'sdk-cache-v1'),handles);
    const names=await listBoundedNames(history,256),selected=await verifiedHistory(root,lease,names,operationId);
    if(!raw.equals(retiredRestorePolicyBytes(selected.record)))throw unavailable();const r=selected.record;
    const policy=matchRestoreCachePolicy({marker,history:{operationId:r.operationId,installedRecordHash:r.installedRecordHash,retiredHistoryHash:selected.retiredHistoryHash,imageId:r.imageId,platform:r.platform,legacy:r.legacy,appState:r.appState,cache:r.cache},legacy:directoryIdentity(legacy.info),appState:directoryIdentity(anchors.appState.info),cache:directoryIdentity(cache.info)});
    if(!equal(names,await listBoundedNames(history,256))||!(await readPrivateBytes(file)).equals(raw))throw unavailable();await clear();
    await verifyRotationScope(root,lease,parents,[history,cache,...Object.values(anchors)]);
    return Object.freeze({policy,history:selected,policyHash:historyRecordHash(raw)});
  }finally{await closeRotationHandles(handles);}
}
