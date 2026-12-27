import type {PrivateDirectory} from './maintenance-rotation-files.js';
import type {TreeEntry} from './restore-tree-witness.js';
import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import type {RestoreCacheTopologyRequest} from './restore-cache-enrollment-topology.js';
import {cacheMarkerEvidence} from './restore-cache-enrollment-topology.js';
import {inspectApprovedRestoreHistory} from './approved-restore-history-readback.js';
import {retiredRestorePolicyBytes,restoredSdkPolicyMarkerName} from './approved-restore-history-retirement.js';
import {assertApprovedRestoreMountedActualAfterRetirement} from './approved-restore-mounted-actual.js';
import {assertRestoredSdkCacheState} from '../services/api/src/restored-sdk-cache-state.js';
import {captureRestoreRoot,captureRestoreLegacyWithSdkCache,assertRestoreTree} from './restore-tree-witness.js';
import {directoryIdentity,openFixedRestoreRoots} from './restore-physical-roots.js';
import {closeRotationHandles,fdPath,listBoundedNames,metadata,openMaintenanceParents,openPrivateFile,privateDirectory,readPrivateBytes,verifyRotationScope} from './maintenance-rotation-files.js';
const unavailable=()=>Error('Exact retired restore topology unavailable. Preserve all old roots and keep gates fenced.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const prefixes=['.full-restore-review-','.personal-budget-restore-stage-','.backup-stage-','.backup-work-','.full-restore-preserved-','.full-restore-journal'];
const unresolved=(name:string)=>prefixes.some(prefix=>name.startsWith(prefix));
async function verifyPolicyMarker(legacy:PrivateDirectory,history:NonNullable<NonNullable<RestoreCacheTopologyRequest['postbind']>['history']>,r:NonNullable<NonNullable<NonNullable<RestoreCacheTopologyRequest['postbind']>['history']>['record']>,observed:Map<string,TreeEntry>,handles:FileHandle[]){
    if(history.policy){const bytes=retiredRestorePolicyBytes(r),file=await openPrivateFile(join(fdPath(legacy.handle),restoredSdkPolicyMarkerName),BigInt(bytes.length),handles),read=await readPrivateBytes(file);
      if(!read.equals(bytes)||!equal(cacheMarkerEvidence(restoredSdkPolicyMarkerName,file.info,read),history.policy))throw unavailable();observed.delete(restoredSdkPolicyMarkerName);
    }else if(observed.has(restoredSdkPolicyMarkerName))throw unavailable();

}
/** All active names gone except the exact operation retirement fence until
 * immutable seal and active cache policy are both verified. Original raw
 * Actual root identity/mount remains bound; SDK cache shape positively checked. */
export async function verifyRetiredRestoreTopology(root:string,lease:unknown,request:RestoreCacheTopologyRequest):Promise<void>{
  const postbind=request.postbind,running=request.running,history=postbind?.history,args=postbind?.historyScope,r=history?.record,o=request.observation;
  if(!postbind||!running||!history?.activeRetired||!args||!r||!o.cache)throw unavailable();
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),hard=parents.hardened,backups=await privateDirectory(join(fdPath(hard.handle),'backups'),join(hard.canonical,'backups'),handles);
    async function workspace(){const allowed=history!.fenceRemoved?[]:[history!.fence.name];if((await listBoundedNames(hard,256)).some(name=>unresolved(name)&&!allowed.includes(name))||(await listBoundedNames(backups,10000)).some(unresolved))throw unavailable();}
    await workspace();if(!equal((await inspectApprovedRestoreHistory(root,lease,r.operationId)).record,r))throw unavailable();
    const anchors=await openFixedRestoreRoots(hard,handles),actual=await assertApprovedRestoreMountedActualAfterRetirement(args,running.expectation,running.mountedProof);
    if(!equal(directoryIdentity(anchors.actual.info),actual.mountIdentity)||!equal(directoryIdentity(anchors.appState.info),r.appState)||!equal(directoryIdentity(anchors.legacy.info),r.legacy))throw unavailable();
    const app=await captureRestoreRoot(anchors.appState),legacy=await captureRestoreLegacyWithSdkCache(anchors.legacy,r.cache);
    assertRestoreTree(postbind.baseline.appState,app,true);
    const prior=new Map(postbind.baseline.legacy),observed=new Map(legacy);prior.delete('sdk-cache-v1');observed.delete('sdk-cache-v1');
    await verifyPolicyMarker(anchors.legacy,history,r,observed,handles);
    assertRestoreTree(prior,observed,true);
    await assertRestoredSdkCacheState(join(anchors.legacy.canonical,'sdk-cache-v1'),r.cache,postbind.selected,postbind.cacheLocalId);
    await workspace();if(!history.fenceRemoved&&!await metadata(join(fdPath(hard.handle),history.fence.name)))throw unavailable();
    await verifyRotationScope(root,lease,parents,[backups,...Object.values(anchors)]);
  }finally{await closeRotationHandles(handles);}
}
