import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareOwnedApiChild, prepareOwnedFrontendChild, proveOwnedChildrenClosed, isOwnedApiExpectedRestoreExit } from './maintenance-owned-children.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const unavailable=phase=>Error('No se pudo verificar el arranque supervisado de Personal Budget. Conserva los archivos existentes.'+(phase?' [OWNED_PARENT:'+phase+']':''));
const canonicalPorts=Object.freeze({api:3000,frontend:4173});
function spawnFixedChild(entry,environment,fd) {
  return spawn(process.execPath,['--import','tsx',join(root,'scripts',entry)],{
    cwd:root,env:environment,stdio:['inherit','inherit','inherit','ipc',fd],
    // The foreground launcher alone handles Ctrl+C; owned children retire via
    // exact inherited IPC, never a foreground process-group broadcast.
    shell:false,windowsHide:true,detached:true,
  });
}
function disconnected(child) {
  if(child?.connected)try{child.disconnect();}catch{/* uncertain; preserve marker */}
}
function observeUnexpectedExit(child) {
  return new Promise(resolve=>{
    if(child.exitCode!==null||child.signalCode!==null){resolve();return;}
    child.once('exit',()=>resolve());child.once('error',()=>resolve());
  });
}

/** Fixed approved parent; normal entry selects it only after positively verified
 * Linux kernel prerequisites. Child shutdown is exclusively the owned IPC protocol. */
async function launchOwnedRuntime(restoreAuthority) {
  const {readApprovedLocalConfig,assertApprovedRuntime,assertRuntimeContainer}=await import('./actual-runtime-preflight.ts');
  const {assertFreshInitializationComplete}=await import('./actual-fresh-initialization.ts');
  const {requireFreePort}=await import('./local-port-guard.ts');
  const {withActualRuntimeLockLease,claimApprovedRuntimeOwner,withApprovedOwnedRuntimeLockLease,retireApprovedRuntimeOwner}=await import('./actual-runtime-lock.mjs');
  const {assertOwnerKernelPrerequisite,acquireOwnerKernelGuard,ownerKernelDescriptor,releaseOwnerKernelGuard}=await import('./maintenance-owner-kernel-lease.mjs');
  const {loadConfig}=await import('../services/api/dist/config.js');
  const {parseMagicDnsOrigin}=await import('../packages/app-config/src/index.ts');
  const {approvedOwnedChildEnvironment}=await import('./maintenance-approved-environment.ts');
  const {nodeRuntimeFailure}=await import('../services/api/dist/node-runtime.js');
  const {inspectRetiredMaintenanceClear}=await import('./maintenance-journal-history.ts');
  const {assertBackupWorkspaceClear}=await import('./actual-backup-work.ts');
  const {createApprovedBackupController}=await import('./maintenance-approved-backup.ts');
  const restoreSupervisor=restoreAuthority?await import('./maintenance-approved-restore-supervisor.ts'):undefined;
  const maintenanceGate=restoreAuthority?(await import('./approved-maintenance-operation-gate.ts')).createApprovedMaintenanceOperationGate():undefined;
  if(nodeRuntimeFailure(process.versions.node))throw unavailable();
  await assertOwnerKernelPrerequisite(); // no marker or child before positive prerequisite
  const ownerBootId=randomUUID(),parent=Object.freeze(Object.create(null));
  let guard,owner,api,frontend,apiChild,frontendChild,ports,approvedAtLaunch,backupController,restoreController,guardedInitial;
  const unexpected=Promise.withResolvers();
  let shuttingDown=false;
  let phase='STARTUP_LEASE';
  function observeApi(child) {
    void observeUnexpectedExit(child).then(()=>{
      if(child===apiChild&&!shuttingDown&&backupController?.status()?.phase!=='stopping'&&
        !(restoreAuthority&&api&&isOwnedApiExpectedRestoreExit(api,ownerBootId,child)))unexpected.resolve();
    });
  }
  async function sameLaunchConfiguration() {
    const current=await readApprovedLocalConfig(root);
    const keys=Object.keys(approvedAtLaunch).sort();
    if(Object.keys(current.values).length!==keys.length||keys.some(key=>current.values[key]!==approvedAtLaunch[key]))throw unavailable();
    return current;
  }
  async function fenceWithoutProof() {
    // Drop forwarding and inherited control channels only; no forced kill,
    // foreign process manipulation, marker deletion or positive closure claim.
    void api?.fence().catch(()=>undefined);
    void api?.abandon().catch(()=>undefined);
    disconnected(apiChild);disconnected(frontendChild);
    if(guard){await releaseOwnerKernelGuard(root,guard).catch(()=>undefined);guard=undefined;}
  }
  async function startReadyChildren(approved,inherited,lease){
      phase='API_CHILD_READY';
      if(restoreSupervisor)await restoreSupervisor.startOwnedApiWithVerifiedRestorePolicy(root,lease,api,ownerBootId,{kind:'observe-current'});
      else await api.start({kind:'observe-current'});
      phase='FRONTEND_CONFIG';
      const config=loadConfig(approved.values);
      // Existing local configuration; the child independently revalidates it
      // and the marker/guard before binding its Vite listener.
      const configuration={
        frontendPort:canonicalPorts.frontend,
        magicDnsOrigin:parseMagicDnsOrigin(approved.values.APP_MAGICDNS_ORIGIN)??null,
        localAccessToken:config.localAccessToken??null,allowedOrigins:[...config.allowedOrigins],
      };
      phase='FRONTEND_CHILD_PREPARE';
      frontendChild=spawnFixedChild('maintenance-approved-frontend-entry.mjs',
        {PATH:process.env.PATH,PERSONAL_BUDGET_RUNTIME_MODE:'approved'},inherited.fd);
      void observeUnexpectedExit(frontendChild).then(()=>{if(!shuttingDown)unexpected.resolve();});
      frontend=prepareOwnedFrontendChild(frontendChild,ownerBootId,canonicalPorts.frontend,configuration,api.capability);
      phase='FRONTEND_CHILD_READY';
      await frontend.start();
      phase='STARTUP_LEASE_RELEASE';
  }
  try{
    await withActualRuntimeLockLease(root,async lease=>{
      phase='APPROVED_CONFIG';
      const approved=await readApprovedLocalConfig(root);
      approvedAtLaunch=Object.freeze({...approved.values});
      const environment=approvedOwnedChildEnvironment(approved.values);
      phase='FRESH_INITIALIZATION';
      await assertFreshInitializationComplete(root,approved);
      phase='APPROVED_RUNTIME';
      const runtime=await assertApprovedRuntime(root,approved.dataDirectory);
      await assertRuntimeContainer(root,runtime,approved.dataDirectory,'running');
      phase='MAINTENANCE_FENCE';
      if((await inspectRetiredMaintenanceClear(root,lease)).kind!=='clear')throw unavailable();
      await assertBackupWorkspaceClear(root,lease,approved.backupDirectory);
      phase='CANONICAL_PORTS';
      await requireFreePort(canonicalPorts.api);await requireFreePort(canonicalPorts.frontend);
      phase='KERNEL_GUARD_ACQUIRE';
      guard=await acquireOwnerKernelGuard(root,lease);
      phase='KERNEL_GUARD_DESCRIPTOR';
      const inherited=await ownerKernelDescriptor(root,guard);
      // The exact API child stays inert: no SDK, direct listener or private
      // socket accepted until the parent writes the complete durable marker.
      phase='API_CHILD_PREPARE';
      apiChild=spawnFixedChild('maintenance-approved-api-entry.mjs',environment,inherited.fd);observeApi(apiChild);
      api=await prepareOwnedApiChild(apiChild,ownerBootId,canonicalPorts.api);
      ports=Object.freeze({...canonicalPorts,private:api.capability.port});
      phase='OWNER_MARKER_CLAIM';
      owner=await claimApprovedRuntimeOwner(root,lease,parent,guard,{
        ownerBootId,imageId:runtime.identity.imageId,platform:runtime.identity.platform,ports,
      });
      if(restoreAuthority){guardedInitial=true;return;}
      await startReadyChildren(approved,inherited,lease);
    });
    if(guardedInitial){
      phase='FRESH_APPROVED_STARTUP_LEASE';
      await withApprovedOwnedRuntimeLockLease(root,owner,parent,async lease=>{
        const approved=await sameLaunchConfiguration();
        const inherited=await ownerKernelDescriptor(root,guard);
        await startReadyChildren(approved,inherited,lease);
      });
    }
  }catch{await fenceWithoutProof();throw unavailable(phase);}
  // The actual approved owner is ready and the startup lease released.
  // Backup authority is not available until this exact inherited child opts in.
  async function replaceApi(lease,contextKey,operationId) {
    const approved=await sameLaunchConfiguration();
    const inherited=await ownerKernelDescriptor(root,guard);
    apiChild=spawnFixedChild('maintenance-approved-api-entry.mjs',approvedOwnedChildEnvironment(approved.values),inherited.fd);
    observeApi(apiChild);
    api=await prepareOwnedApiChild(apiChild,ownerBootId,canonicalPorts.api,ports.private);
    const selection={kind:'require-exact-fenced',key:contextKey,operationId};
    if(restoreSupervisor)await restoreSupervisor.startOwnedApiWithVerifiedRestorePolicy(root,lease,api,ownerBootId,selection);
    else await api.start(selection);
    return api;
  }
  async function preserveFailedOperation(operationId) {
    // Keep parent-owned authenticated status alive if its forwarding gate can
    // be proved closed. Old or replacement API must never keep accepting work.
    if(frontend.state==='open')await frontend.pause(operationId).catch(()=>undefined);
    void api?.fence().catch(()=>undefined);void api?.abandon().catch(()=>undefined);
    disconnected(apiChild);
    if(frontend.state!=='paused')disconnected(frontendChild);
  }
  backupController=createApprovedBackupController({root,ownerBootId,owner,parent,ports,frontend,api:()=>api,replaceApi,
    assertLaunchConfiguration:sameLaunchConfiguration,onFailure:preserveFailedOperation,
    ...(maintenanceGate?{maintenanceGate,attachRestorationAfterBackup:next=>restoreController.attach(next)}:{})});
  if(restoreSupervisor){
    restoreController=restoreSupervisor.createApprovedRestoreSupervisor({root,ownerBootId,owner,parent,guard,frontend,api:()=>api,gate:maintenanceGate,
      adopt(next,child){api=next;apiChild=child;observeApi(child);},attachBackup:next=>backupController.attach(next),
      assertLaunchConfiguration:sameLaunchConfiguration,onFailure:preserveFailedOperation},restoreAuthority);
  }
  try{await backupController.attach(api);if(restoreController)await restoreController.attach(api);}
  catch{await fenceWithoutProof();throw unavailable();}
  let closure;
  async function stop() {
    shuttingDown=true;backupController.sealForShutdown();restoreController?.sealForShutdown();
    try{
      await backupController.settled();await restoreController?.settled();
      if(backupController.status()?.phase==='failed'||restoreController?.status()?.phase==='failed')throw unavailable();
      await withApprovedOwnedRuntimeLockLease(root,owner,parent,async lease=>{
        if((await inspectRetiredMaintenanceClear(root,lease)).kind!=='clear')throw unavailable();
        const operationId=randomUUID();
        await frontend.pause(operationId);
        await api.drain(operationId);
        await api.close();
        await frontend.close();
        const proof=await proveOwnedChildrenClosed(api,frontend,ownerBootId,ports);
        await retireApprovedRuntimeOwner(root,lease,owner,parent,proof);
        guard=undefined;
      });
    }catch{await fenceWithoutProof();throw unavailable();}
  }
  // Internal, positive startup result. Shutdown uses the fixed protocol once.
  // The foreground launcher keeps this parent alive until exact shutdown.
  return Object.freeze({
    ports,
    childExit:unexpected.promise,
    ...(restoreController?{observeRetentionForAcceptance:(candidate,survivor)=>restoreController.observeRetentionForAcceptance(candidate,survivor)}:{}),
    shutdown(){closure??=stop();return closure;},
  });
}

/** Normal approved entry remains creation-only while restore validation is pending. */
export function launchApprovedOwnedRuntime(){return launchOwnedRuntime(undefined);}
/** Explicit private published native acceptance only; never selected by the
 * ordinary launcher, a route, or a user environment flag. */
export async function launchApprovedRestoreAcceptanceRuntime(){
  const {createApprovedRestoreAcceptanceAuthority}=await import('./maintenance-approved-restore-supervisor.ts');
  const authority=await createApprovedRestoreAcceptanceAuthority(root);
  return launchOwnedRuntime(authority);
}
