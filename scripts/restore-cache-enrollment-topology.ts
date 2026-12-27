import type {HistoryActiveTopology,HistoryRetirementScope} from './approved-restore-history-retirement.js';
import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from './approved-restore-api-prebind.js';
import type {PostbindTopologyBaseline} from './approved-restore-postbind-topology.js';
import type {ActualRemoteBudgetRecord} from '@personal-budget/actual-adapter';
import type {RunningExecutionScope} from './approved-restore-mounted-actual.js';
import {createHash} from 'node:crypto';
import type {BigIntStats} from 'node:fs';
import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {encodeApprovedRestoreStartupRecord,type ApprovedRestoreStartupRecord} from './approved-restore-startup-record.js';
import type {ApprovedRestoreRecord} from './approved-restore-journal-record.js';
import type {CacheEnrollmentObservation,PrivateCacheMarkerEvidence} from './approved-restore-cache-enrollment.js';
import {assertDistinctRootTrees,captureFixedRestoreRoots,directoryIdentity,openFixedRestoreRoots,physicalTreeWitness,restoreOperationNames,type RestoreRootAnchors} from './restore-physical-roots.js';
import {assertRestoreTree,captureRestoreRoot,captureRestoreLegacyWithSdkCache,type RestoreTree} from './restore-tree-witness.js';
import {closeRotationHandles,fdPath,listBoundedNames,metadata,openMaintenanceParents,openPrivateFile,privateDirectory,readPrivateBytes,verifyRotationScope,type PrivateDirectory} from './maintenance-rotation-files.js';
import {verifyHeldArchivePairFiles,type HeldArchivePair} from './canonical-archive-source.js';

const unavailable=()=>Error('Exact restore cache transition unavailable. Preserve all roots and archives.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const prefixes=['.full-restore-review-','.personal-budget-restore-stage-','.backup-stage-','.backup-work-','.full-restore-preserved-','.full-restore-journal'];
const unresolved=(name:string)=>prefixes.some(prefix=>name.startsWith(prefix));
export interface StartupMarkerTopology{readonly record:ApprovedRestoreStartupRecord;readonly marker:PrivateCacheMarkerEvidence}
export interface RunningCacheTopology{readonly scope:RunningExecutionScope;readonly expectation:unknown;readonly mountedProof:unknown;readonly record:ApprovedRestoreStartupRecord;readonly marker:PrivateCacheMarkerEvidence|null;readonly inventory?:StartupMarkerTopology}
export interface PostbindCacheTopology{readonly scope:RestoreApiPrebindScope;readonly prebind:ApprovedRestoreApiPrebind;readonly controller:unknown;readonly topologyProof:unknown;readonly baseline:PostbindTopologyBaseline;readonly selected:ActualRemoteBudgetRecord|undefined;readonly cacheLocalId:string|null;readonly markers?:{readonly apiStarted:StartupMarkerTopology;readonly fencedReady:StartupMarkerTopology|null};readonly history?:HistoryActiveTopology;readonly historyScope?:HistoryRetirementScope}
export interface RestoreCacheTopologyRequest{readonly record:ApprovedRestoreRecord;readonly installedRecordHash:string;readonly beforeLegacy:RestoreTree;readonly observation:CacheEnrollmentObservation;readonly startup?:StartupMarkerTopology;readonly running?:RunningCacheTopology;readonly postbind?:PostbindCacheTopology}
export function cacheMarkerEvidence(name:string,info:BigIntStats,bytes:Buffer):PrivateCacheMarkerEvidence{
  return {name,identity:{...directoryIdentity(info),nlink:String(info.nlink),size:String(info.size),mtimeNs:String(info.mtimeNs),ctimeNs:String(info.ctimeNs)},digest:sha(bytes)};
}
async function readMarker(hard:PrivateDirectory,expected:PrivateCacheMarkerEvidence,bytes:Buffer,handles:FileHandle[]){
  const file=await openPrivateFile(join(fdPath(hard.handle),expected.name),BigInt(bytes.length),handles),actual=await readPrivateBytes(file);
  if(!actual.equals(bytes)||!equal(cacheMarkerEvidence(expected.name,file.info,actual),expected))throw unavailable();
}
function verifyLegacy(before:RestoreTree,after:RestoreTree,obs:CacheEnrollmentObservation){
  if(!obs.cache){assertRestoreTree(before,after,true);return;}
  const child=after.get('sdk-cache-v1');if(!child||child.type!=='directory'||!equal(directoryIdentity(child.stat),obs.cache)||after.size!==before.size+1)throw unavailable();
  const old=new Map(after);old.delete('sdk-cache-v1');assertRestoreTree(before,old,true);
}
async function startupMarkers(hard:PrivateDirectory,request:RestoreCacheTopologyRequest,handles:FileHandle[]):Promise<string[]>{
  const {record,installedRecordHash,observation:o}=request,allowed:string[]=[];
  if(request.startup){
    const {record:startup,marker}=request.startup;
    if(!o.created||!o.cache||startup.phase!=='startup-planned'||startup.operationId!==record.operationId||startup.installedRecordHash!==installedRecordHash||
      startup.enrollmentIntentHash!==o.intent.digest||startup.enrollmentCreatedHash!==o.created.digest||!equal(startup.cacheIdentity,o.cache)||
      marker.name!=='.full-restore-preserved-startup-'+record.operationId+'.intent.json')throw unavailable();
    await readMarker(hard,marker,Buffer.from(encodeApprovedRestoreStartupRecord(startup)),handles);allowed.push(marker.name);
  }
  return allowed;
}
async function runningMarkers(hard:PrivateDirectory,request:RestoreCacheTopologyRequest,handles:FileHandle[]):Promise<string[]>{
  const {record,installedRecordHash}=request,allowed:string[]=[];
  if(request.running){
    const {record:running,marker}=request.running;const name='.full-restore-preserved-startup-'+record.operationId+'.actual-started.json';
    if(!request.startup||running.phase!=='actual-started'||running.operationId!==record.operationId||running.installedRecordHash!==installedRecordHash||!equal(running.mountIdentity,record.switchProgress!.completion!.live.actual.identity))throw unavailable();
    if(marker){if(marker.name!==name)throw unavailable();await readMarker(hard,marker,Buffer.from(encodeApprovedRestoreStartupRecord(running)),handles);allowed.push(name);}
    else if(await metadata(join(fdPath(hard.handle),name)))throw unavailable();
  }
  if(request.running?.inventory){
    const {record:inventory,marker}=request.running.inventory;
    const name='.full-restore-preserved-startup-'+record.operationId+'.inventory-observed.json';
    if(inventory.phase!=='inventory-observed'||inventory.operationId!==record.operationId||inventory.installedRecordHash!==installedRecordHash||marker.name!==name)throw unavailable();
    await readMarker(hard,marker,Buffer.from(encodeApprovedRestoreStartupRecord(inventory)),handles);allowed.push(name);
  }
  return allowed;
}
async function postbindMarkers(hard:PrivateDirectory,request:RestoreCacheTopologyRequest,handles:FileHandle[]):Promise<string[]>{
  const postbind=request.postbind;if(!postbind?.markers)return [];
  const {apiStarted,fencedReady}=postbind.markers,operation=request.record.operationId,base='.full-restore-preserved-startup-'+operation;
  if(apiStarted.record.phase!=='api-started'||apiStarted.record.operationId!==operation||apiStarted.marker.name!==base+'.api-started.json')throw unavailable();
  await readMarker(hard,apiStarted.marker,Buffer.from(encodeApprovedRestoreStartupRecord(apiStarted.record)),handles);
  const allowed=[apiStarted.marker.name];
  if(fencedReady){
    if(fencedReady.record.phase!=='fenced-ready'||fencedReady.record.operationId!==operation||fencedReady.marker.name!==base+'.fenced-ready.json')throw unavailable();
    await readMarker(hard,fencedReady.marker,Buffer.from(encodeApprovedRestoreStartupRecord(fencedReady.record)),handles);allowed.push(fencedReady.marker.name);
  }else if(await metadata(join(fdPath(hard.handle),base+'.fenced-ready.json')))throw unavailable();
  if(postbind.history){
    const {fence,bytes}=postbind.history;if(fence.name!=='.full-restore-preserved-retirement-'+operation+'.intent.json')throw unavailable();
    await readMarker(hard,fence,bytes,handles);allowed.push(fence.name);
  }
  return allowed;
}
async function markers(hard:PrivateDirectory,request:RestoreCacheTopologyRequest,handles:FileHandle[]){
  const {record,installedRecordHash,observation:o}=request,base='.full-restore-preserved-cache-'+record.operationId;
  if(o.intent.name!==base+'.intent.json'||o.created&&o.created.name!==base+'.created.json'||o.created&&!o.cache)throw unavailable();
  const common={version:1,kind:'approved-restore-cache-enrollment',operationId:record.operationId,ownerBootId:record.ownerBootId,previousApiBootId:record.apiBootId,installedRecordHash,cacheName:'sdk-cache-v1',legacyBefore:record.switchProgress!.completion!.live.legacy};
  await readMarker(hard,o.intent,Buffer.from(JSON.stringify({...common,phase:'intent'})+'\n'),handles);
  if(o.created)await readMarker(hard,o.created,Buffer.from(JSON.stringify({...common,phase:'created',intentHash:o.intent.digest,cache:o.cache,legacyAfter:o.legacyAfter})+'\n'),handles);
  else if(await metadata(join(fdPath(hard.handle),base+'.created.json')))throw unavailable();
  const allowed=[o.intent.name,...(o.created?[o.created.name]:[])];
  allowed.push(...await startupMarkers(hard,request,handles));
  allowed.push(...await runningMarkers(hard,request,handles));
  allowed.push(...await postbindMarkers(hard,request,handles));
  return allowed;
}
async function verifyLiveTopology(request:RestoreCacheTopologyRequest,liveAnchors:RestoreRootAnchors,old:Awaited<ReturnType<typeof captureFixedRestoreRoots>>,dev:bigint):Promise<void>{
  const {record,observation:o,beforeLegacy}=request,progress=record.switchProgress!;
    if(request.running){
      const {assertApprovedRestoreMountedActual,assertApprovedRestoreMountedActualAfterBind}=await import('./approved-restore-mounted-actual.js');
      const proof=request.postbind?await assertApprovedRestoreMountedActualAfterBind(request.postbind.scope,request.postbind.prebind,request.postbind.controller,request.running.expectation,request.running.mountedProof):await assertApprovedRestoreMountedActual(...request.running.scope,request.running.expectation,request.running.mountedProof);
      if(!equal(proof.mountIdentity,progress.completion!.live.actual.identity)||!equal(directoryIdentity(liveAnchors.actual.info),proof.mountIdentity))throw unavailable();
      const app=await captureRestoreRoot(liveAnchors.appState),legacy=request.postbind&&o.cache?await captureRestoreLegacyWithSdkCache(liveAnchors.legacy,o.cache):await captureRestoreRoot(liveAnchors.legacy);
      if(!equal(physicalTreeWitness(app),progress.completion!.live.appState))throw unavailable();
      if(request.postbind){
        if(!o.cache)throw unavailable();
        const {assertRestoredSdkCacheState}=await import('../services/api/src/restored-sdk-cache-state.js');
        await assertRestoredSdkCacheState(join(liveAnchors.legacy.canonical,'sdk-cache-v1'),o.cache,request.postbind.selected,request.postbind.cacheLocalId);
        assertRestoreTree(request.postbind.baseline.appState,app,true);
      }else if(!equal(physicalTreeWitness(legacy),o.legacyAfter))throw unavailable();
      const actual=new Map([['',{type:'directory' as const,stat:liveAnchors.actual.info,size:0n}]]);
      assertDistinctRootTrees({actual,appState:app,legacy},dev,old.trees);
      verifyLegacy(beforeLegacy,legacy,o);
    }else{
      const live=await captureFixedRestoreRoots(liveAnchors,dev);assertDistinctRootTrees(live.trees,dev,old.trees);
      if(!equal(live.witness.actual,progress.completion!.live.actual)||!equal(live.witness.appState,progress.completion!.live.appState)||!equal(live.witness.legacy,o.legacyAfter))throw unavailable();
      verifyLegacy(beforeLegacy,live.trees.legacy,o);
    }

}
async function openKnownPreserved(hard:PrivateDirectory,request:RestoreCacheTopologyRequest,originalName:string,handles:FileHandle[]):Promise<PrivateDirectory>{
  const history=request.postbind?.history,record=request.record;
  const open=(name:string)=>privateDirectory(join(fdPath(hard.handle),name),join(hard.canonical,name),handles);
  if(!history?.relocated)return open(originalName);
  const historyRoot=await open('.full-restore-history'),op=await privateDirectory(join(fdPath(historyRoot.handle),record.operationId),join(historyRoot.canonical,record.operationId),handles);
  if(!equal(directoryIdentity(historyRoot.info),history.record?.historyRootIdentity)||!equal(directoryIdentity(op.info),history.record?.historyOperationIdentity)||await metadata(join(fdPath(hard.handle),originalName)))throw unavailable();
  return privateDirectory(join(fdPath(op.handle),'preserved'),join(op.canonical,'preserved'),handles);
}
/** Fixed installed topology, only one own enrollment child and one/two exact
 * immutable records. No ordinary workspace exception or install authority. */
export async function verifyRestoreCacheTopology(root:string,lease:unknown,request:RestoreCacheTopologyRequest):Promise<void>{
  const {record,observation:o}=request,progress=record.switchProgress,plan=record.install;
  if(record.phase!=='install-verified'||!progress?.completion||!plan?.stage)throw unavailable();
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),hard=parents.hardened,names=restoreOperationNames(record.operationId);
    const open=(name:string)=>privateDirectory(join(fdPath(hard.handle),name),join(hard.canonical,name),handles);
    const stage=await open(names.stage),backups=await open('backups'),history=request.postbind?.history,preserved=await openKnownPreserved(hard,request,names.preserved,handles);
    const allowed=new Set([names.stage,...(history?.relocated?[]:[names.preserved]),'.full-restore-journal',...await markers(hard,request,handles)]);
    async function workspace(){if((await listBoundedNames(hard,256)).some(name=>unresolved(name)&&!allowed.has(name))||(await listBoundedNames(backups,10000)).some(unresolved)||(await listBoundedNames(stage,1)).length||!equal(await listBoundedNames(preserved,4),['actual-api','actual-server-data','app-state']))throw unavailable();}
    if(!equal(directoryIdentity(hard.info),progress.hardenedRootIdentity)||!equal(directoryIdentity(stage.info),plan.stage.rootIdentity)||!equal(directoryIdentity(preserved.info),progress.preservedRootIdentity))throw unavailable();
    await workspace();
    const liveAnchors=await openFixedRestoreRoots(hard,handles),oldAnchors=await openFixedRestoreRoots(preserved,handles);
    const old=await captureFixedRestoreRoots(oldAnchors,hard.info.dev);
    if(!equal(old.witness,progress.completion.preserved)||!o.cache&&!equal(o.legacyAfter,progress.completion.live.legacy))throw unavailable();
    await verifyLiveTopology(request,liveAnchors,old,hard.info.dev);
    await workspace();await markers(hard,request,handles);
    await verifyRotationScope(root,lease,parents,[backups,stage,preserved,...Object.values(liveAnchors),...Object.values(oldAnchors)]);
  }finally{await closeRotationHandles(handles);}
}
export async function verifyHeldCacheTopologyAndPairFiles(root:string,lease:unknown,request:RestoreCacheTopologyRequest,pair:HeldArchivePair):Promise<void>{
  await verifyRestoreCacheTopology(root,lease,request);await verifyHeldArchivePairFiles(pair);
}
