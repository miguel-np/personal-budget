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
  const {createLocalApiRuntime,createRestoredLocalApiRuntime,createRestoredPolicyLocalApiRuntime} = await import('../services/api/dist/local-api-runtime.js');
  const {prepareRestoredSdkAdmissionAuthority,prepareRestoredPolicyStartupAuthority}=await import('../services/api/dist/restored-sdk-admission-authority.js');
  const {prepareRestoredSdkStartupAuthority}=await import('../services/api/dist/restored-sdk-startup-authority.js');
  const {parseBackupCreationAuthority,parseBackupCreationReservation}=await import('../services/api/dist/backup-creation.js');
  const {readBackupCreationFilesystem}=await import('../services/api/dist/backup-creation-filesystem.js');
  const {createOwnedRestoreChildIpc}=await import('../services/api/dist/maintenance-restore-ipc.js');
  const {nodeRuntimeFailure} = await import('../services/api/dist/node-runtime.js');
  const {readApprovedLocalConfig, assertEnrollment} = await import('./actual-runtime-preflight.ts');
  const {approvedOwnedRuntimeEnvironment}=await import('./maintenance-approved-environment.ts');
  if (nodeRuntimeFailure(process.versions.node)) throw unavailable();
  async function commonRuntime(trustedRuntime,ownership,kind,grant) {
    let phase='APPROVED_CONFIG',runtime,backupIpc,restoreIpc;
    try{
      const config = await readApprovedLocalConfig(root);
      phase='ENROLLMENT';
      await assertEnrollment(root, config.runtime);
      phase='OWNER_FD_BEFORE_RUNTIME';
      await assertApprovedOwnerMarker(root, ownership.ownerBootId, config.runtime.identity, ownership.privatePort);
      phase='BACKUP_IPC';
      backupIpc=createOwnedBackupChildIpc({ownerBootId:ownership.ownerBootId,apiBootId:ownership.bootId,
        parseAuthority:parseBackupCreationAuthority,parseReservation:parseBackupCreationReservation,
        readFilesystem:()=>readBackupCreationFilesystem(root)});
      // Only a positively verified disposable published fixture may expose
      // the owned restore transport while native acceptance is incomplete.
      // It stays inert until the exact inherited parent enables its bridge.
      if(process.env.PB_PUBLISHED_ACCEPTANCE==='1'){
        phase='RESTORE_ACCEPTANCE_FIXTURE';
        const {assertPublishedAcceptanceRoot}=await import('./hardened-candidate-fixture.ts');
        await assertPublishedAcceptanceRoot(root);
        restoreIpc=createOwnedRestoreChildIpc({ownerBootId:ownership.ownerBootId,apiBootId:ownership.bootId});
      }
      phase='LOCAL_API_RUNTIME';
      const trusted=Object.freeze({...trustedRuntime,backupCreation:backupIpc.runtime,...(restoreIpc?{ownedBackupRestoration:restoreIpc}:{})}),environment=approvedOwnedRuntimeEnvironment(config.values);
      if(kind==='restored'){const permit=await prepareRestoredSdkStartupAuthority(root,ownership,grant);runtime=await createRestoredLocalApiRuntime(root,environment,trusted,permit);}
      else if(kind==='policy'){const permit=await prepareRestoredPolicyStartupAuthority(root,ownership,grant);runtime=await createRestoredPolicyLocalApiRuntime(root,environment,trusted,permit);}
      else runtime=await createLocalApiRuntime(root,environment,trusted);
      phase='OWNER_FD_AFTER_RUNTIME';
      await assertApprovedOwnerMarker(root, ownership.ownerBootId, config.runtime.identity, ownership.privatePort);
      return {...runtime,close:async()=>{backupIpc.close();restoreIpc?.close();await runtime.close();},...(kind==='restored'?{async admitRestored(retired,readiness){const permit=await prepareRestoredSdkAdmissionAuthority(root,ownership,grant,retired,readiness);await runtime.budgetContext.admitRestoredSdkContext(permit);}}:{})};
    } catch {
      process.stderr.write('No se pudo verificar la API supervisada. [OWNED_API:'+phase+']\n');
      backupIpc?.close();restoreIpc?.close();
      await runtime?.close().catch(()=>undefined);
      throw unavailable();
    }
  }
  serveOwnedApiChild((trusted,ownership)=>commonRuntime(trusted,ownership,'ordinary'),3000,
    (trusted,ownership,grant)=>commonRuntime(trusted,ownership,'restored',grant),
    (trusted,ownership,grant)=>commonRuntime(trusted,ownership,'policy',grant));
}
