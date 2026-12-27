import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertApprovedOwnerMarker } from './maintenance-approved-owner-marker.mjs';
import { createOwnedBackupChildIpc } from './maintenance-backup-ipc.mjs';
import { serveOwnedApiChild } from './maintenance-owned-api-lifecycle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const unavailable = () => new Error('Approved runtime owner could not be verified.');
export { assertApprovedOwnerMarker as assertApprovedOwnedApiMarker } from './maintenance-approved-owner-marker.mjs';

/** Dormant internal approved entry for the future owned launcher.
 * No CLI, env flag, listener or production call site is enabled here.
 */
export async function serveApprovedOwnedApiChild() {
  if (!process.connected || typeof process.send !== 'function') throw unavailable();
  // Reuse compiled API construction and canonical approved config; no Docker
  // command or user-provided path is accepted by this child.
  const {createLocalApiRuntime} = await import('../services/api/dist/local-api-runtime.js');
  const {parseBackupCreationAuthority,parseBackupCreationReservation}=await import('../services/api/dist/backup-creation.js');
  const {readBackupCreationFilesystem}=await import('../services/api/dist/backup-creation-filesystem.js');
  const {nodeRuntimeFailure} = await import('../services/api/dist/node-runtime.js');
  const {readApprovedLocalConfig, assertEnrollment} = await import('./actual-runtime-preflight.ts');
  const {approvedOwnedRuntimeEnvironment}=await import('./maintenance-approved-environment.ts');
  if (nodeRuntimeFailure(process.versions.node)) throw unavailable();
  serveOwnedApiChild(async (trustedRuntime, ownership) => {
    let phase='APPROVED_CONFIG',runtime,backupIpc;
    try{
      const config = await readApprovedLocalConfig(root);
      phase='ENROLLMENT';
      await assertEnrollment(root, config.runtime);
      phase='OWNER_FD_BEFORE_RUNTIME';
      await assertApprovedOwnerMarker(root, ownership.ownerBootId, config.runtime.identity, ownership.privatePort);
      phase='BACKUP_IPC';
      backupIpc=createOwnedBackupChildIpc({ownerBootId:ownership.ownerBootId,apiBootId:ownership.bootId,
        parseAuthority:parseBackupCreationAuthority,parseReservation:parseBackupCreationReservation,
        restoreEnabled:true,
        readFilesystem:()=>readBackupCreationFilesystem(root)});
      phase='LOCAL_API_RUNTIME';
      runtime=await createLocalApiRuntime(root,approvedOwnedRuntimeEnvironment(config.values),Object.freeze({...trustedRuntime,backupCreation:backupIpc.runtime}));
      phase='OWNER_FD_AFTER_RUNTIME';
      await assertApprovedOwnerMarker(root, ownership.ownerBootId, config.runtime.identity, ownership.privatePort);
      return {...runtime,close:async()=>{backupIpc.close();await runtime.close();}};
    } catch {
      process.stderr.write('No se pudo verificar la API supervisada. [OWNED_API:'+phase+']\n');
      backupIpc?.close();
      await runtime?.close().catch(()=>undefined);
      throw unavailable();
    }
  }, 3000);
}
