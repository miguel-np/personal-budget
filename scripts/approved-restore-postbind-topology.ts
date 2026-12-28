import type {HistoryRetirementScope} from './approved-restore-history-retirement.js';
import type {PostbindCacheTopology} from './restore-cache-enrollment-topology.js';
import {createHash} from 'node:crypto';
import type {FileHandle} from 'node:fs/promises';
import {assertApprovedRestoreApiPrebind,type RestoreApiPrebindScope,type ApprovedRestoreApiPrebind} from './approved-restore-api-prebind.js';
import {assertApprovedRestoreInventoryGrant} from './approved-restore-inventory-marker.js';
import {readApprovedInstalledRestoreTranscript} from './approved-restore-journal.js';
import {captureRestoreRoot,type RestoreTree} from './restore-tree-witness.js';
import {directoryIdentity,openFixedRestoreRoots,physicalTreeWitness} from './restore-physical-roots.js';
import {closeRotationHandles,openMaintenanceParents,verifyRotationScope} from './maintenance-rotation-files.js';

declare const brand:unique symbol;
export interface ApprovedRestorePostbindTopology{readonly [brand]:true}
const unavailable=()=>Error('Exact prebound restored API topology unavailable. Preserve all roots and both fenced gates.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const key=(id:string)=>createHash('sha256').update('personal-budget:actual:'+id).digest('hex');
type View=Awaited<ReturnType<typeof assertApprovedRestoreApiPrebind>>;
type Grant=Awaited<ReturnType<typeof assertApprovedRestoreInventoryGrant>>;
export interface PostbindTopologyBaseline{readonly view:View;readonly grant:Grant;readonly appState:RestoreTree;readonly legacy:RestoreTree}
interface Binding{readonly scope:RestoreApiPrebindScope;readonly prebind:unknown;readonly baseline:PostbindTopologyBaseline;busy:boolean;failed:boolean;active?:PostbindCacheTopology}
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function exact(scope:RestoreApiPrebindScope,prebind:unknown,proof:unknown){
  const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;
  if(!b||b.failed||b.prebind!==prebind||!b.scope.every((x,i)=>scope[i]===x))throw unavailable();return b;
}
/** Before the fresh private API listener binds. Capture exact original PB
 * app-state and legacy tree, including the empty separate SDK cache. No
 * migration, selection or new child permission is granted by this witness. */
export async function prepareApprovedRestorePostbindTopology(...args:[...RestoreApiPrebindScope,prebindProof:unknown]):Promise<ApprovedRestorePostbindTopology>{
  const scope=args.slice(0,-1) as RestoreApiPrebindScope,prebind=args.at(-1),[root,lease,permit,journal,safety,stage,preserved,completion]=scope;
  if(!prebind||typeof prebind!=='object'||attempted.has(prebind))throw unavailable();
  const view=await assertApprovedRestoreApiPrebind(...scope,prebind),grant=await assertApprovedRestoreInventoryGrant(...scope);
  if(attempted.has(prebind)||view.inventoryDigest!==grant.inventoryHash)throw unavailable();attempted.add(prebind);
  const transcript=await readApprovedInstalledRestoreTranscript(root,lease,permit,journal,safety,stage,preserved,completion),handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),anchors=await openFixedRestoreRoots(parents.hardened,handles);
    const appState=await captureRestoreRoot(anchors.appState),legacy=await captureRestoreRoot(anchors.legacy),child=legacy.get('sdk-cache-v1');
    if(!child||child.type!=='directory'||!equal(directoryIdentity(child.stat),grant.record.cacheIdentity)||[...legacy.keys()].some(path=>path.startsWith('sdk-cache-v1/'))||
      !equal(physicalTreeWitness(appState),transcript.record.switchProgress?.completion?.live.appState)||transcript.installedRecordHash!==grant.record.installedRecordHash||
      !equal(directoryIdentity(anchors.actual.info),grant.record.actualIdentity))throw unavailable();
    const selected=grant.inventory.filter(row=>key(row.fileId)===view.previousContextKey);
    if(selected.length!==(view.selection.kind==='require-previous'?1:0))throw unavailable();
    await verifyRotationScope(root,lease,parents,Object.values(anchors));
    if(!equal(view,await assertApprovedRestoreApiPrebind(...scope,prebind))||!equal(grant,await assertApprovedRestoreInventoryGrant(...scope)))throw unavailable();
    const proof=Object.freeze(Object.create(null)) as ApprovedRestorePostbindTopology;
    bindings.set(proof,{scope:[...scope],prebind,baseline:{view,grant,appState,legacy},busy:false,failed:false});return proof;
  }finally{await closeRotationHandles(handles);}
}
/** Read-only original witness reference for the future actual private
 * postbind controller. It does not assert any running child or authorize a
 * marker, history retirement or admission. */
export function readApprovedRestorePostbindTopologyBaseline(scope:RestoreApiPrebindScope,prebind:unknown,proof:unknown):PostbindTopologyBaseline{
  const b=exact(scope,prebind,proof);return structuredClone(b.baseline);
}

/** Only active exact parent-held proof, after genuine fresh fenced child
 * readiness. Original selected budget is the only permitted cache row. */
export async function assertApprovedRestorePostbindArchiveScope(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown,markerProof?:unknown,historyProof?:unknown):Promise<void>{
  const b=exact(scope,prebind,topologyProof);if(b.busy)throw unavailable();b.busy=true;
  try{
    const {assertApprovedRestoreOperationAfterBind}=await import('./approved-restore-review.js');
    const {readApprovedRestoredApiTopologyProof}=await import('./maintenance-owned-children.mjs');
    if(readApprovedRestoredApiTopologyProof(scope,prebind,controller)!==topologyProof)throw unavailable();
    const authority=await assertApprovedRestoreOperationAfterBind(scope,prebind,controller),ready=authority.readiness,{view,grant}=b.baseline;
    if(authority.freshApiBootId!==view.freshApiBootId||ready.inventoryDigest!==view.inventoryDigest||authority.reservation.operationId!==view.operationId||
      (view.selection.kind==='require-previous'?(ready.status!=='configured'||ready.contextKey!==view.previousContextKey||!ready.cacheLocalId):ready.status!=='budget_selection_required'||ready.cacheLocalId!==null))throw unavailable();
    const selected=grant.inventory.find(row=>key(row.fileId)===view.previousContextKey);
    const markers=markerProof?await (await import('./approved-restore-fenced-ready-markers.js')).readApprovedRestoreApiReadyMarkerScope(scope,prebind,controller,topologyProof,markerProof):undefined;
    const history=historyProof?await (await import('./approved-restore-history-retirement.js')).readApprovedRestoreHistoryActiveScope(scope,prebind,controller,topologyProof,markerProof,historyProof):undefined;
    b.active={scope,prebind,controller,topologyProof,baseline:b.baseline,selected,cacheLocalId:ready.cacheLocalId,...(markers?{markers}:{}),...(history?{history}:{})};
    const {assertApprovedRestoreCacheEnrollmentForPostbind}=await import('./approved-restore-cache-enrollment.js');
    await assertApprovedRestoreCacheEnrollmentForPostbind(scope,prebind,controller,topologyProof);
  }catch(error){b.failed=true;throw error;}finally{delete b.active;b.busy=false;}
}
export function readApprovedRestorePostbindArchiveRequest(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown):PostbindCacheTopology{
  const b=exact(scope,prebind,topologyProof);if(!b.active||b.active.controller!==controller)throw unavailable();return b.active;
}

/** Distinct exact final retirement writer after original active journal and
 * startup markers were removed. Still actual same fenced owner/child. */
export async function assertApprovedRestoreFinalHistoryArchiveScope(...args:HistoryRetirementScope):Promise<void>{
  const [scope,prebind,controller,topologyProof,readyProof,historyProof]=args,b=exact(scope,prebind,topologyProof);if(b.busy)throw unavailable();b.busy=true;
  try{
    const {assertApprovedRestoreOperationAfterBind}=await import('./approved-restore-review.js');
    const {readApprovedRestoredApiTopologyProof}=await import('./maintenance-owned-children.mjs');
    if(readApprovedRestoredApiTopologyProof(scope,prebind,controller)!==topologyProof)throw unavailable();
    const authority=await assertApprovedRestoreOperationAfterBind(scope,prebind,controller),ready=authority.readiness,{view,grant}=b.baseline;
    if(authority.freshApiBootId!==view.freshApiBootId||ready.inventoryDigest!==view.inventoryDigest||authority.reservation.operationId!==view.operationId||
      (view.selection.kind==='require-previous'?(ready.status!=='configured'||ready.contextKey!==view.previousContextKey||!ready.cacheLocalId):ready.status!=='budget_selection_required'||ready.cacheLocalId!==null))throw unavailable();
    const {readApprovedRestoreHistoryActiveScope}=await import('./approved-restore-history-retirement.js');
    const history=await readApprovedRestoreHistoryActiveScope(...args);if(!history.activeRetired||!history.record)throw unavailable();
    b.active={scope,prebind,controller,topologyProof,baseline:b.baseline,selected:grant.inventory.find(row=>key(row.fileId)===view.previousContextKey),cacheLocalId:ready.cacheLocalId,history,historyScope:args};
    const {assertApprovedRestoreCacheEnrollmentForPostbind}=await import('./approved-restore-cache-enrollment.js');
    await assertApprovedRestoreCacheEnrollmentForPostbind(scope,prebind,controller,topologyProof);
    void readyProof;void historyProof;
  }catch(error){b.failed=true;throw error;}finally{delete b.active;b.busy=false;}
}
