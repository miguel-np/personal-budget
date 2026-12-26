import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveOwnedFrontendChild } from './maintenance-frontend-ipc.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const unavailable=()=>new Error('Approved frontend owner could not be verified.');

/** Dormant inherited IPC entry; only a future proven launcher may invoke it.
 * The canonical local config and fixed owner marker are independently checked. */
export async function serveApprovedOwnedFrontendChild() {
  if (!process.connected||typeof process.send!=='function') throw unavailable();
  const {startOwnedFrontend}=await import('./maintenance-owned-frontend.mjs');
  const {assertApprovedOwnerMarker}=await import('./maintenance-approved-owner-marker.mjs');
  const {readApprovedLocalConfig,assertEnrollment}=await import('./actual-runtime-preflight.ts');
  const {loadConfig}=await import('../services/api/dist/config.js');
  const {nodeRuntimeFailure}=await import('../services/api/dist/node-runtime.js');
  const {parseMagicDnsOrigin}=await import('../packages/app-config/src/index.ts');
  if (nodeRuntimeFailure(process.versions.node)) throw unavailable();
  serveOwnedFrontendChild(async (options,ownership)=>{
    async function assertOwner(privatePort) {
      let phase='PRIVATE_PORT';
      try{
        if (privatePort!==options.owner.port) throw unavailable();
        phase='APPROVED_CONFIG';
        const approved=await readApprovedLocalConfig(root);
        phase='ENROLLMENT';
        await assertEnrollment(root,approved.runtime);
        phase='OWNER_FD';
        await assertApprovedOwnerMarker(root,ownership.ownerBootId,approved.runtime.identity,privatePort);
        phase='FRONTEND_CONFIG';
        const config=loadConfig(approved.values);
        if (options.frontendPort!==4173||options.magicDnsOrigin!==parseMagicDnsOrigin(approved.values.APP_MAGICDNS_ORIGIN)||
          options.localAccessToken!==config.localAccessToken||options.allowedOrigins.length!==config.allowedOrigins.length||
          options.allowedOrigins.some((value,index)=>value!==config.allowedOrigins[index])) throw unavailable();
      }catch{process.stderr.write('No se pudo verificar el frontend supervisado. [OWNED_FRONTEND:'+phase+']\n');throw unavailable();}
    }
    await assertOwner(options.owner.port);
    try{return await startOwnedFrontend({...options,assertOwner});}
    catch{process.stderr.write('No se pudo verificar el frontend supervisado. [OWNED_FRONTEND:PREVIEW_PEER]\n');throw unavailable();}
  },4173);
}
