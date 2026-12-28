import { writeFileSync } from 'node:fs';
import { mkdir,readFile,readdir,rename,rm,writeFile,type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { HARDENED_IMAGE,HARDENED_MARKER } from '../../../scripts/actual-runtime-provenance.js';
import { extractAndValidateBackup } from '../../../scripts/backup-bundle-validation.js';
import { buildPhysicalRestoreStage,syncPhysicalRestoreStage } from '../../../scripts/physical-restore-stage.js';
import { closeRotationHandles,fdPath,openMaintenanceParents,privateDirectory } from '../../../scripts/maintenance-rotation-files.js';
import { directoryIdentity,observeFixedRestoreRoots,restoreOperationNames,restoreRootNames,type RestorePreservedRoots,type RestoreStagedRoots,type RestorePhysicalTree } from '../../../scripts/restore-physical-roots.js';
import { openFixedArchivePair,observeFixedArchiveReadback,openHeldArchivePair,verifyHeldArchivePair,type HeldArchivePair } from '../../../scripts/canonical-archive-source.js';
import { resolveApprovedRuntimeForHost,type ValidatedActualRuntime } from '../../../scripts/actual-runtime-preflight.js';
import { encryptBackupFile } from '../../../scripts/backup-encryption.js';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import type { MaintenanceParents,PrivateDirectory } from '../../../scripts/maintenance-rotation-files.js';
import { prepareSyntheticFullRestorePreview } from '../../../scripts/full-restore-preflight.js';
import { fixture,roots,evidence,archiveName,hash } from './full-restore-fixture.js';
beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.restoreAllMocks();vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
describe.skipIf(process.platform!=='linux')('genuine post-preservation archive scope boundary',()=>{
  it('rejects ordinary lease, synthetic confirmation and structurally forged stage/preservation proofs without any writes',async()=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const names=await readdir(f.hardened);
      const {confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const {assertApprovedRestoreMovementArchiveScope}=await import('../../../scripts/approved-restore-retained-stage.js');
      const {assertApprovedRestoreStageScopeForMovement}=await import('../../../scripts/approved-restore-stage-scope.js');
      await expect(assertApprovedRestoreMovementArchiveScope(f.root,lease,confirmation,{},{},{},{})).rejects.toThrow();
      const handles:never[]=[];
      await expect(assertApprovedRestoreStageScopeForMovement(f.root,lease,confirmation,{},{},{},{},{},handles)).rejects.toThrow();
      expect(handles).toHaveLength(0);expect(await readdir(f.hardened)).toEqual(names);expect(await evidence(f)).toEqual(before);
    });
  });
});
const operation='c0d3d5c1-c734-41aa-b098-0f76e3888c11';
type Movement={action:'preserve'|'install';root:'actual'|'appState'|'legacy';source:RestorePhysicalTree;result:null};
interface PairFixture{
  f:Awaited<ReturnType<typeof fixture>>;lease:unknown;plan:{preserved:RestorePreservedRoots;stage:RestoreStagedRoots};
  progress:{hardenedRootIdentity:ReturnType<typeof directoryIdentity>;preservedRootIdentity:ReturnType<typeof directoryIdentity>;moves:Movement[];completion:null};
  pair:HeldArchivePair;parents:MaintenanceParents;backups:PrivateDirectory;preserved:PrivateDirectory;runtime:ValidatedActualRuntime;
}
async function withHeldFixture(test:(scope:PairFixture)=>Promise<void>){
  const f=await fixture('installation');
  for(const name of Object.values(restoreRootNames))await mkdir(join(f.hardened,name),{mode:0o700});
  await writeFile(join(f.hardened,restoreRootNames.actual,HARDENED_MARKER),HARDENED_IMAGE+'\n',{mode:0o600});
  for(const name of Object.values(restoreRootNames))await writeFile(join(f.hardened,name,'prior'),'old private '+name,{mode:0o600});
  const safetyName='personal-budget-20261226T140000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c15.tar.gz.enc';
  await withActualRuntimeLockLease(f.root,async lease=>{
    const handles:FileHandle[]=[];
    try{
      const names=restoreOperationNames(operation),prior=await observeFixedRestoreRoots(f.root,lease,operation);
      const parents=await openMaintenanceParents(f.root,lease,handles);
      const path=join(f.hardened,names.stage);
      await mkdir(path,{mode:0o700});
      const scratch=await privateDirectory(path,path,handles),key=await readFile(f.keyFile);
      let extracted:Awaited<ReturnType<typeof extractAndValidateBackup>>;
      try{
        extracted=await extractAndValidateBackup(f.root,f.archive,key,scratch.canonical,true);
        const safetyPath=join(f.backups,safetyName);
        await encryptBackupFile(join(f.root,'fixture-source','fixture.tar.gz'),safetyPath,key);
        await writeFile(safetyPath+'.sha256',checksumSidecarContents(safetyName,hash(await readFile(safetyPath))),{mode:0o600});
      }finally{key.fill(0);}
      const staged=await buildPhysicalRestoreStage(f.root,lease,operation,scratch,extracted,f.manifestHash,prior);
      await rm(extracted.stage,{recursive:true});
      await syncPhysicalRestoreStage(f.root,lease,operation,scratch,prior,staged);
      const preservedPath=join(f.hardened,names.preserved);
      await mkdir(preservedPath,{mode:0o700});
      const preserved=await privateDirectory(preservedPath,preservedPath,handles);
      await parents.hardened.handle.sync();
      const plan={preserved:prior,stage:staged};
      const progress={hardenedRootIdentity:directoryIdentity(parents.hardened.info),preservedRootIdentity:directoryIdentity(preserved.info),moves:[] as Movement[],completion:null};
      const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),f.backups,handles),runtime=await resolveApprovedRuntimeForHost(f.root);
      async function expected(name:string){
        const files=await openFixedArchivePair(parents,backups,name,BigInt(Number.MAX_SAFE_INTEGER),handles);
        return {name,expected:await observeFixedArchiveReadback(parents,backups,[files.archive,files.sidecar,files.key],name,runtime,f.manifestHash)};
      }
      const pair=await openHeldArchivePair(parents,backups,await expected(archiveName),await expected(safetyName),handles);
      await verifyHeldArchivePair(parents,backups,pair,runtime);
      await test({f,lease,plan,progress,pair,parents,backups,preserved,runtime});
    }finally{await closeRotationHandles(handles);}
  });
}
describe.skipIf(process.platform!=='linux')('held archive pair and fixed movement topology readback (synthetic only)',()=>{
  it('observes exact known stage/preserved scope and keeps an unrecorded physical move unverified',async()=>{
    await withHeldFixture(async({f,lease,plan,progress,pair,parents,preserved})=>{
      const {verifyHeldMoveTopologyAndPairFiles}=await import('../../../scripts/restore-root-move-readback.js');
      expect((await verifyHeldMoveTopologyAndPairFiles(f.root,lease,operation,plan,progress,pair)).state).toBe('exact_recorded');
      progress.moves.push({action:'preserve',root:'actual',source:plan.preserved.actual,result:null});
      expect((await verifyHeldMoveTopologyAndPairFiles(f.root,lease,operation,plan,progress,pair)).state).toBe('pending_before');
      // Disposable cooperating fixture only, NOT an approved atomic mover.
      await rename(join(fdPath(parents.hardened.handle),restoreRootNames.actual),join(fdPath(preserved.handle),restoreRootNames.actual));
      await parents.hardened.handle.sync();await preserved.handle.sync();
      const readback=await verifyHeldMoveTopologyAndPairFiles(f.root,lease,operation,plan,progress,pair);
      expect(readback.state).toBe('pending_after_unverified');expect(readback.next).toBeNull();
      expect(await readFile(join(preserved.canonical,restoreRootNames.actual,'prior'),'utf8')).toBe('old private actual-server-data');
    });
  });
  it.each(['exact','descendant','archive'])('final result pairs exact consumed observation with held archives: %s',async drift=>{
    await withHeldFixture(async({f,lease,plan,progress,pair,parents,preserved})=>{
      const {observeRestoreMoveBefore,observeRestoreMoveAfter,releaseRestoreMoveObservation}=await import('../../../scripts/restore-root-move-observation.js');
      const {verifyHeldMoveResultTopologyAndPairFiles,verifyHeldMoveTopologyAndPairFiles}=await import('../../../scripts/restore-root-move-readback.js');
      const observation=await observeRestoreMoveBefore(f.root,lease,operation,plan,progress);
      try{
        progress.moves.push({action:'preserve',root:'actual',source:plan.preserved.actual,result:null});
        // Disposable cooperating fixture only, not the native authority.
        await rename(join(fdPath(parents.hardened.handle),restoreRootNames.actual),join(fdPath(preserved.handle),restoreRootNames.actual));
        await parents.hardened.handle.sync();await preserved.handle.sync();
        const destination=await observeRestoreMoveAfter(f.root,lease,observation,progress);
        if(drift==='exact'){
          expect(await verifyHeldMoveResultTopologyAndPairFiles(f.root,lease,operation,plan,progress,pair,observation)).toEqual({topology:{state:'pending_after_unverified',next:null},destination});
        }else{
          const changed=drift==='descendant'?join(preserved.canonical,restoreRootNames.actual,'prior'):f.archive;
          await writeFile(changed,await readFile(changed));
          if(drift==='descendant')expect((await verifyHeldMoveTopologyAndPairFiles(f.root,lease,operation,plan,progress,pair)).state).toBe('pending_after_unverified');
          await expect(verifyHeldMoveResultTopologyAndPairFiles(f.root,lease,operation,plan,progress,pair,observation)).rejects.toThrow();
        }
      }finally{await releaseRestoreMoveObservation(f.root,lease,observation);}
    });
  });
  it.each(['physical','archive','unknown-backups','unknown-hardened'])('rejects late %s drift with both archive descriptor sets held',async kind=>{
    await withHeldFixture(async({f,lease,plan,progress,pair,parents,backups,runtime})=>{
      const {verifyHeldMoveTopologyAndPairFiles}=await import('../../../scripts/restore-root-move-readback.js');
      if(kind==='physical'){
        const original=join(f.hardened,restoreRootNames.appState,'prior'),bytes=await readFile(original);
        const safety=pair[1].files[0]!.handle,stream=safety.createReadStream.bind(safety);
        let changed=false;
        vi.spyOn(safety,'createReadStream').mockImplementation(options=>{changed=true;writeFileSync(original,bytes);return stream(options);});
        await verifyHeldArchivePair(parents,backups,pair,runtime);
        expect(changed).toBe(true);
      }else if(kind==='archive'){
        const bytes=await readFile(f.archive);await writeFile(f.archive,bytes);
      }else{
        const parent=kind==='unknown-backups'?f.backups:f.hardened;
        await mkdir(join(parent,'.full-restore-preserved-unknown'),{mode:0o700});
      }
      await expect(verifyHeldMoveTopologyAndPairFiles(f.root,lease,operation,plan,progress,pair)).rejects.toThrow();
      if(kind==='unknown-backups'||kind==='unknown-hardened'){
        expect(await readdir(join(kind==='unknown-backups'?f.backups:f.hardened,'.full-restore-preserved-unknown'))).toEqual([]);
      }
    });
  });
});
