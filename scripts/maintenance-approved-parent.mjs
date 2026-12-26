import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareOwnedApiChild, prepareOwnedFrontendChild, proveOwnedChildrenClosed } from './maintenance-owned-children.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const unavailable=phase=>Error('No se pudo verificar el arranque supervisado de Personal Budget. Conserva los archivos existentes.'+(phase?' [OWNED_PARENT:'+phase+']':''));
const canonicalPorts=Object.freeze({api:3000,frontend:4173});
const criticalEnvironment=['APP_ACCESS_TOKEN','APP_MAGICDNS_ORIGIN','APP_ALLOWED_ORIGINS'];

function approvedEnvironment(values) {
  // The actual API and Vite child must use exactly the same private
  // authorization and origin configuration; don't silently change shell config.
  if (criticalEnvironment.some(name=>process.env[name]!==undefined&&process.env[name]!==values[name]) ||
      process.env.DEBUG || process.env.NODE_DEBUG || process.env.NODE_DEBUG_NATIVE) throw unavailable();
  return {...values,...process.env,PERSONAL_BUDGET_RUNTIME_MODE:'approved'};
}
function spawnFixedChild(entry,environment,fd) {
  return spawn(process.execPath,['--import','tsx',join(root,'scripts',entry)],{
    cwd:root,env:environment,stdio:['inherit','inherit','inherit','ipc',fd],
    shell:false,windowsHide:true,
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

/** Dormant, fixed approved parent. No user flag or production command calls it
 * until native owned lifecycle + explicit recovery are verified. No backup
 * intent or action exists in this entry yet.
 */
export async function launchApprovedOwnedRuntime() {
  const {readApprovedLocalConfig,assertApprovedRuntime,assertRuntimeContainer}=await import('./actual-runtime-preflight.ts');
  const {assertFreshInitializationComplete}=await import('./actual-fresh-initialization.ts');
  const {requireFreePort}=await import('./local-port-guard.ts');
  const {withActualRuntimeLockLease,claimApprovedRuntimeOwner,withApprovedOwnedRuntimeLockLease,retireApprovedRuntimeOwner}=await import('./actual-runtime-lock.mjs');
  const {assertOwnerKernelPrerequisite,acquireOwnerKernelGuard,ownerKernelDescriptor,releaseOwnerKernelGuard}=await import('./maintenance-owner-kernel-lease.mjs');
  const {loadConfig}=await import('../services/api/dist/config.js');
  const {parseMagicDnsOrigin}=await import('../packages/app-config/src/index.ts');
  const {nodeRuntimeFailure}=await import('../services/api/dist/node-runtime.js');
  if(nodeRuntimeFailure(process.versions.node))throw unavailable();
  await assertOwnerKernelPrerequisite(); // no marker or child before positive prerequisite
  const ownerBootId=randomUUID(),parent=Object.freeze(Object.create(null));
  let guard,owner,api,frontend,apiChild,frontendChild,ports;
  let phase='STARTUP_LEASE';
  async function fenceWithoutProof() {
    // Drop forwarding and inherited control channels only; no forced kill,
    // foreign process manipulation, marker deletion or positive closure claim.
    void api?.fence().catch(()=>undefined);
    void api?.abandon().catch(()=>undefined);
    disconnected(apiChild);disconnected(frontendChild);
    if(guard){await releaseOwnerKernelGuard(root,guard).catch(()=>undefined);guard=undefined;}
  }
  try{
    await withActualRuntimeLockLease(root,async lease=>{
      phase='APPROVED_CONFIG';
      const approved=await readApprovedLocalConfig(root);
      const environment=approvedEnvironment(approved.values);
      phase='FRESH_INITIALIZATION';
      await assertFreshInitializationComplete(root,approved);
      phase='APPROVED_RUNTIME';
      const runtime=await assertApprovedRuntime(root,approved.dataDirectory);
      await assertRuntimeContainer(root,runtime,approved.dataDirectory,'running');
      phase='CANONICAL_PORTS';
      await requireFreePort(canonicalPorts.api);await requireFreePort(canonicalPorts.frontend);
      phase='KERNEL_GUARD_ACQUIRE';
      guard=await acquireOwnerKernelGuard(root,lease);
      phase='KERNEL_GUARD_DESCRIPTOR';
      const inherited=await ownerKernelDescriptor(root,guard);
      // The exact API child stays inert: no SDK, direct listener or private
      // socket accepted until the parent writes the complete durable marker.
      phase='API_CHILD_PREPARE';
      apiChild=spawnFixedChild('maintenance-approved-api-entry.mjs',environment,inherited.fd);
      api=await prepareOwnedApiChild(apiChild,ownerBootId,canonicalPorts.api);
      ports=Object.freeze({...canonicalPorts,private:api.capability.port});
      phase='OWNER_MARKER_CLAIM';
      owner=await claimApprovedRuntimeOwner(root,lease,parent,guard,{
        ownerBootId,imageId:runtime.identity.imageId,platform:runtime.identity.platform,ports,
      });
      phase='API_CHILD_READY';
      await api.start({kind:'observe-current'});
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
      frontend=prepareOwnedFrontendChild(frontendChild,ownerBootId,canonicalPorts.frontend,configuration,api.capability);
      phase='FRONTEND_CHILD_READY';
      await frontend.start();
      phase='STARTUP_LEASE_RELEASE';
    });
  }catch{await fenceWithoutProof();throw unavailable(phase);}
  // Both exact children ready and the startup lease released. Parent keeps its
  // kernel FD; children retain the same inherited OFD throughout the session.
  let closure;
  async function stop() {
    try{
      await withApprovedOwnedRuntimeLockLease(root,owner,parent,async lease=>{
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
  // Normal launcher signal integration and backup-action supervisor come only
  // after native acceptance of this exact lifecycle.
  return Object.freeze({
    ports,
    childExit:Promise.race([observeUnexpectedExit(apiChild),observeUnexpectedExit(frontendChild)]),
    shutdown(){closure??=stop();return closure;},
  });
}
