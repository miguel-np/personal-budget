import { verifySyntheticStagedInstallation, type SyntheticRestoreInstallationWitness } from './synthetic-restore-installation.js';
import type { extractAndValidateBackup } from './backup-bundle-validation.js';
import { assertCompletedWorkspacesClear } from './canonical-archive-workspace.js';
import { recheckSourceBytes,sameReadback,type Readback } from './canonical-archive-source.js';
import { verifyReadbackAuthority,type ReviewAuthority } from './canonical-archive-inputs.js';
import { verifyCanonicalRestoreStage } from './canonical-restore-stage.js';
import { resolveApprovedRuntimeForHost,type ValidatedActualRuntime } from './actual-runtime-preflight.js';
import { type openMaintenanceParents,verifyPrivateFile,verifyRotationScope,type PrivateFile,type PrivateDirectory } from './maintenance-rotation-files.js';

const unavailable=()=>Error('Full restore review unavailable. Preserve the archive, checksum and original key; no restore was attempted.');
interface RehearsalInputs {
  readonly readback:Readback;readonly extracted:Awaited<ReturnType<typeof extractAndValidateBackup>>;readonly scratch:PrivateDirectory;
  readonly archive:PrivateFile;readonly sidecar:PrivateFile;readonly key:PrivateFile;readonly archiveName:string;readonly digest:string;readonly keyBytes:Buffer;
  readonly sources:readonly PrivateFile[];readonly runtime:ValidatedActualRuntime;readonly parents:Awaited<ReturnType<typeof openMaintenanceParents>>;
  readonly directories:readonly PrivateDirectory[];readonly backups:PrivateDirectory;
}
export async function verifyRehearsal(root:string,lease:unknown,authority:ReviewAuthority,rehearsal:{readonly readback:Readback;readonly expires:number},input:RehearsalInputs):Promise<SyntheticRestoreInstallationWitness>{
  const {readback,extracted,scratch,archive,sidecar,key,archiveName,digest,keyBytes,sources,runtime,parents,directories}=input;
  if(authority.kind!=='synthetic'||!sameReadback(rehearsal.readback,readback)||performance.now()>=rehearsal.expires)throw unavailable();
  const witness=await verifySyntheticStagedInstallation(root,lease,scratch,extracted);
  // Recheck the selected archive, checksum, original key and context after private staging.
  await recheckSourceBytes(archive,sidecar,key,archiveName,digest,keyBytes);
  for(const source of sources)await verifyPrivateFile(source);
  if(JSON.stringify(await resolveApprovedRuntimeForHost(root))!==JSON.stringify(runtime)||performance.now()>=rehearsal.expires)throw unavailable();
  await verifyRotationScope(root,lease,parents,[...directories,scratch]);
  return witness;
}

export type CanonicalStageRequest={readonly kind:'synthetic';readonly binding:{readonly readback:Readback;readonly expires:number}}|{readonly kind:'approved';readonly expected:Readback};

export async function verifyCanonicalStage(root:string,lease:unknown,authority:ReviewAuthority,request:CanonicalStageRequest,input:RehearsalInputs):Promise<void>{
  const {readback,extracted,scratch,archive,sidecar,key,archiveName,digest,keyBytes,sources,runtime,parents,directories,backups}=input;
  const synthetic=request.kind==='synthetic';
  if(synthetic?(authority.kind!=='synthetic'||performance.now()>=request.binding.expires||!sameReadback(request.binding.readback,readback)):
    (authority.kind!=='selected-readback'||!sameReadback(request.expected,readback)))throw unavailable();
  await verifyCanonicalRestoreStage(root,lease,scratch,extracted,!synthetic,readback.manifestHash);
  if(!synthetic){
    await assertCompletedWorkspacesClear(parents,backups,scratch);
    await verifyReadbackAuthority(root,lease,authority);
  }else if(performance.now()>=request.binding.expires)throw unavailable();
  await recheckSourceBytes(archive,sidecar,key,archiveName,digest,keyBytes);
  for(const source of sources)await verifyPrivateFile(source);
  if(JSON.stringify(await resolveApprovedRuntimeForHost(root))!==JSON.stringify(runtime))throw unavailable();
  await verifyRotationScope(root,lease,parents,[...directories,scratch]);
}
