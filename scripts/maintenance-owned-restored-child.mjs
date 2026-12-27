import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {bindOwnedTransport,connectVerifiedOwner} from './maintenance-owner-transport.mjs';
import {parseRetiredRestoreAdmissionGrant} from './maintenance-restored-retired-provenance.mjs';
import {assertApprovedRuntimeOwnerLease} from './actual-runtime-lock.mjs';
const fixedProjectRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
/** The normal controller constructs exactly one private lifecycle instance.
 * Alternate factories cannot create controllers recognized by its private
 * maps or owner/review closures. No browser-facing or structural admission. */
export function createOwnedRestoredLifecycle({active,exact,idValid,context,observeExit,deadline,refused,emptyPeerHealth,exchange,verifyRestorePause,restoreLaunchPause,adoptRestoredApi,assertAdoptedRestoredApiChild,unavailable}){
const restoredLaunches=new WeakMap(),restoredAttempts=new WeakSet();
async function restoreLaunchOwner(binding){
  const {scope,view,pause}=binding;
  if(await assertApprovedRuntimeOwnerLease(scope[0],scope[1],view.ownerBootId)!==pause.marker||
    restoreLaunchPause(scope,view,binding.pausedProof)!==pause)throw unavailable();
}
function restoredReady(message,view,kind){
  const common={version:1,kind,bootId:view.freshApiBootId,port:view.ports.api,operationId:view.operationId,inventoryDigest:view.inventoryDigest};
  if(view.selection.kind==='selection-required')return exact(message,{...common,status:'budget_selection_required',contextKey:null,movementContext:null,cacheLocalId:null});
  return view.selection.kind==='require-previous'&&typeof message?.movementContext==='string'&&context.test(message.movementContext)&&
    message.movementContext!==view.previousMovementContext&&message.movementContext!==view.selection.key&&idValid(message?.cacheLocalId)&&
    exact(message,{...common,status:'configured',contextKey:view.selection.key,movementContext:message.movementContext,cacheLocalId:message.cacheLocalId});
}
function restoredReadiness(message){
  return Object.freeze({status:message.status,contextKey:message.contextKey,movementContext:message.movementContext,inventoryDigest:message.inventoryDigest,cacheLocalId:message.cacheLocalId});
}
async function fixedRestoredChild(scope,view,guard){
  const root=scope[0];
  if(root!==fixedProjectRoot)throw unavailable();
  const {assertOwnerKernelGuard,ownerKernelDescriptor}=await import('./maintenance-owner-kernel-lease.mjs');
  const {readApprovedLocalConfig}=await import('./actual-runtime-preflight.ts');
  const {approvedOwnedChildEnvironment}=await import('./maintenance-approved-environment.ts');
  const marker=await assertApprovedRuntimeOwnerLease(root,scope[1],view.ownerBootId);
  const config=await readApprovedLocalConfig(root),identity=await assertOwnerKernelGuard(root,guard,false);
  const inherited=await ownerKernelDescriptor(root,guard);
  if(!exact(marker.guard,identity)||!exact(marker.guard,inherited.identity)||
    marker.imageId!==config.runtime.identity.imageId||marker.platform!==config.runtime.identity.platform||!exact(marker.ports,view.ports))throw unavailable();
  const child=spawn(process.execPath,['--import','tsx',join(root,'scripts','maintenance-approved-api-entry.mjs')],{
    cwd:root,env:approvedOwnedChildEnvironment(config.values),stdio:['inherit','inherit','inherit','ipc',inherited.fd],shell:false,windowsHide:true,detached:true,
  });
  void observeExit(child);
  return child;
}
async function fenceRestoredLaunch(binding){
  binding.state='failed';
  let closing;
  try{closing=binding.transport?.close();void closing?.catch(()=>undefined);}catch{/* still disconnect the exact child */}
  if(binding.child?.connected)try{binding.child.disconnect();}catch{/* uncertain; preserve current owner and all records */}
  if(closing)await deadline(closing).catch(()=>undefined);
}
async function verifyRestoredPeer(binding,kind='owned-api-restored-fenced-ready',checkOwner=()=>restoreLaunchOwner(binding)){
  const {child,view,transport,capability}=binding;
  await checkOwner();
  if(!active(child)||!transport||!capability)throw unavailable();
  const socket=await connectVerifiedOwner({port:capability.port,key:Buffer.from(capability.key,'hex')},()=>active(child)&&['starting','fenced-ready'].includes(binding.state));
  await emptyPeerHealth(socket,capability.port,true);
  const reply=await exchange(child,{version:1,kind:'owned-api-check-restored-fenced',bootId:capability.bootId,operationId:view.operationId},
    {[kind]:message=>restoredReady(message,view,kind)});
  const ready=restoredReadiness(reply[kind]);
  if(!exact(ready,binding.ready))throw unavailable();
  await checkOwner();
  if(!active(child)||!['starting','fenced-ready'].includes(binding.state))throw unavailable();return ready;
}
/** Fixed restore-only launch consumes genuine prebind on exact inherited child before bind. */
async function launchApprovedRestoredApiChild(inputScope,prebindProof,guard){
  if(!Array.isArray(inputScope)||inputScope.length!==15||!prebindProof||typeof prebindProof!=='object'||restoredAttempts.has(prebindProof))throw unavailable();
  const scope=Object.freeze([...inputScope]);
  const {assertApprovedRestoreApiPrebind,consumeApprovedRestoreApiPrebind,assertApprovedRestoreApiPrebindConsumed}=await import('./approved-restore-api-prebind.ts');
  const {assertApprovedRestoreOperationAuthority,prepareApprovedRestoreOperationPostbind,activateApprovedRestoreOperationPostbind,completeApprovedRestoreOperationPostbind}=await import('./approved-restore-review.ts');
  const view=await assertApprovedRestoreApiPrebind(...scope,prebindProof);
  const operation=await assertApprovedRestoreOperationAuthority(scope[0],scope[1],scope[2]);
  const pausedProof=operation.pausedProof,pause=restoreLaunchPause(scope,view,pausedProof);
  await verifyRestorePause(pause);
  if(restoredAttempts.has(prebindProof))throw unavailable();restoredAttempts.add(prebindProof);
  const binding={scope,prebindProof,view,pause,pausedProof,state:'starting',busy:true};
  try{
    const {prepareApprovedRestorePostbindTopology}=await import('./approved-restore-postbind-topology.ts');
    binding.topologyProof=await prepareApprovedRestorePostbindTopology(...scope,prebindProof);
    const handoff=await prepareApprovedRestoreOperationPostbind(scope,prebindProof);
    binding.child=await fixedRestoredChild(scope,view,guard);
    const consumed=await consumeApprovedRestoreApiPrebind(...scope,prebindProof,binding.child);
    if(consumed.view!==view||!active(binding.child))throw unavailable();
    await activateApprovedRestoreOperationPostbind(scope,prebindProof,handoff,binding.child);
    await restoreLaunchOwner(binding);
    if(!(await Promise.all([view.ports.api,view.ports.private].map(refused))).every(Boolean))throw unavailable();
    const key=randomBytes(32);
    binding.transport=await bindOwnedTransport(binding.child,view.ports.private);
    binding.capability=Object.freeze({bootId:view.freshApiBootId,port:binding.transport.port,key:key.toString('hex')});
    if(binding.transport.port!==view.ports.private)throw unavailable();
    await restoreLaunchOwner(binding);assertApprovedRestoreApiPrebindConsumed(scope,prebindProof,binding.child);
    const ack=await exchange(binding.child,{version:1,kind:'owned-api-start-restored',ownerBootId:view.ownerBootId,bootId:view.freshApiBootId,key:binding.capability.key,privatePort:view.ports.private,grant:consumed.grant},
      {'owned-api-restored-ready':message=>restoredReady(message,view,'owned-api-restored-ready')});
    binding.ready=restoredReadiness(ack['owned-api-restored-ready']);
    if(!binding.transport.open(binding.child))throw unavailable();
    await verifyRestoredPeer(binding);
    binding.state='fenced-ready';binding.busy=false;
    const controller=Object.freeze({bootId:view.freshApiBootId,privatePort:view.ports.private,get state(){return binding.state;},async fence(){if(binding.state==='admitted')throw unavailable();await fenceRestoredLaunch(binding);}});
    restoredLaunches.set(controller,binding);
    await completeApprovedRestoreOperationPostbind(scope,prebindProof,handoff,controller);return controller;
  }catch{await fenceRestoredLaunch(binding);throw unavailable();}
}
/** Actual distinct fresh fenced child, not ordinary C1 readiness. */
async function assertApprovedRestoredApiFenced(scope,prebindProof,controller){
  const binding=restoredLaunches.get(controller);
  if(!binding||binding.prebindProof!==prebindProof||!Array.isArray(scope)||binding.scope.length!==scope.length||
    !binding.scope.every((value,index)=>value===scope[index])||binding.state!=='fenced-ready'||binding.busy)throw unavailable();
  binding.busy=true;
  try{return await verifyRestoredPeer(binding);}
  catch{await fenceRestoredLaunch(binding);throw unavailable();}
  finally{binding.busy=false;}
}


/** Exact private prebind topology for this genuine fenced controller. */
function readApprovedRestoredApiTopologyProof(scope,prebindProof,controller){
  const binding=restoredLaunches.get(controller);
  if(!binding||binding.prebindProof!==prebindProof||!Array.isArray(scope)||binding.scope.length!==scope.length||!binding.scope.every((x,i)=>scope[i]===x)||binding.state!=='fenced-ready'||binding.busy||!binding.topologyProof)throw unavailable();
  return binding.topologyProof;
}

async function freshOwner(binding,root,lease){
  const {scope,view,pause}=binding;
  if(root!==scope[0]||lease===scope[1]||await assertApprovedRuntimeOwnerLease(root,lease,view.ownerBootId)!==pause.marker||restoreLaunchPause(scope,view,binding.pausedProof)!==pause)throw unavailable();
}
function freshBinding(root,controller,ownerBootId,operationId,freshApiBootId){
  const b=restoredLaunches.get(controller);if(!b||b.scope[0]!==root||b.view.ownerBootId!==ownerBootId||b.view.operationId!==operationId||b.view.freshApiBootId!==freshApiBootId||b.state!=='fenced-ready'||b.busy)throw unavailable();return b;
}
/** After retirement the old lease is no longer live. Read-only actual fresh
 * child readiness under a real fresh owner lease, not old pause/refusal. */
async function assertApprovedRestoredApiFencedAfterRetirement(root,lease,controller,ownerBootId,operationId,freshApiBootId){
  const b=freshBinding(root,controller,ownerBootId,operationId,freshApiBootId);b.busy=true;
  try{return await verifyRestoredPeer(b,'owned-api-restored-fenced-ready',()=>freshOwner(b,root,lease));}
  catch{await fenceRestoredLaunch(b);throw unavailable();}finally{b.busy=false;}
}
function assertRetiredAdmissionMatches(binding,grant){
  const {view,ready}=binding;
  if(grant.ownerBootId!==view.ownerBootId||grant.operationId!==view.operationId||grant.freshApiBootId!==view.freshApiBootId||grant.contextKey!==ready.contextKey||grant.movementContext!==ready.movementContext||grant.inventoryDigest!==ready.inventoryDigest||grant.cacheLocalId!==ready.cacheLocalId||binding.state!=='fenced-ready'||binding.busy)throw unavailable();
}
const admissionAttempts=new WeakSet();
/** Only actual verified retired history in the same live owner can open this
 * exact fresh child. Adopts existing listeners and PSK without rebinding. */
async function admitApprovedRestoredApi(root,lease,retiredProof,controller){
  const binding=restoredLaunches.get(controller);if(!binding||binding.scope[0]!==root||binding.state!=='fenced-ready'||binding.busy||!retiredProof||typeof retiredProof!=='object'||admissionAttempts.has(controller))throw unavailable();admissionAttempts.add(controller);
  try{
    const {assertApprovedRestoreRetiredAdmission}=await import('./approved-restore-history-retirement.ts');
    const grant=parseRetiredRestoreAdmissionGrant(await assertApprovedRestoreRetiredAdmission(root,lease,retiredProof,controller)),{view,ready,child,capability}=binding;
    assertRetiredAdmissionMatches(binding,grant);
    binding.busy=true;await freshOwner(binding,root,lease);binding.state='admitting';
    const kind='owned-api-restored-admitted',reply=await exchange(child,{version:1,kind:'owned-api-admit-restored',bootId:view.freshApiBootId,operationId:view.operationId,grant},{[kind]:message=>restoredReady(message,view,kind)});
    if(!exact(restoredReadiness(reply[kind]),ready))throw unavailable();
    const socket=await connectVerifiedOwner({port:capability.port,key:Buffer.from(capability.key,'hex')},()=>active(child)&&binding.state==='admitting');await emptyPeerHealth(socket,capability.port);
    await freshOwner(binding,root,lease);if(!active(child)||binding.state!=='admitting')throw unavailable();const operational=adoptRestoredApi(binding);binding.operational=operational;binding.state='admitted';return operational;
  }catch{await fenceRestoredLaunch(binding);throw unavailable();}finally{binding.busy=false;}
}
/** Exact already-adopted child reference for parent exit monitoring only. */
function readAdmittedRestoredApiChild(restoredController,api,ownerBootId){const b=restoredLaunches.get(restoredController);if(!b||b.state!=='admitted'||b.operational!==api||b.view.ownerBootId!==ownerBootId)throw unavailable();assertAdoptedRestoredApiChild(api,b.child,ownerBootId);return b.child;}
/** Failure-only cleanup of the exact internally adopted generation. The
 * private binding is sufficient even when parent child-readback or mount
 * release failed. Closing a parent relay alone is not child closure. */
async function fenceAdmittedRestoredApi(restoredController,api){
  const binding=restoredLaunches.get(restoredController);
  if(!binding||binding.operational!==api||!binding.child)throw unavailable();
  const relay=Promise.allSettled([api.fence(),api.abandon()]);
  await fenceRestoredLaunch(binding);await deadline(relay).catch(()=>undefined);
  // No positive shutdown/retirement proof is issued by failure cleanup.
}
return Object.freeze({launchApprovedRestoredApiChild,assertApprovedRestoredApiFenced,readApprovedRestoredApiTopologyProof,assertApprovedRestoredApiFencedAfterRetirement,admitApprovedRestoredApi,readAdmittedRestoredApiChild,fenceAdmittedRestoredApi});
}
