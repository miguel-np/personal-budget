import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readdir,rm,writeFile,type FileHandle} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,expect,it} from 'vitest';
import {withActualRuntimeLockLease} from '../../../scripts/actual-runtime-lock.mjs';
import {cacheMarkerEvidence,verifyRestoreCacheTopology,type RestoreCacheTopologyRequest} from '../../../scripts/restore-cache-enrollment-topology.js';
import {captureFixedRestoreRoots,directoryIdentity,openFixedRestoreRoots,restoreOperationNames,restoreRootNames} from '../../../scripts/restore-physical-roots.js';
import {closeRotationHandles,openMaintenanceParents,privateDirectory,writeExclusivePrivateFile} from '../../../scripts/maintenance-rotation-files.js';
import type {ApprovedRestoreRecord} from '../../../scripts/approved-restore-journal-record.js';
const op='11111111-1111-4111-8111-111111111111',owner='22222222-2222-4222-8222-222222222222',api='33333333-3333-4333-8333-333333333333';
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
async function fixture(fn:(root:string,lease:unknown,request:RestoreCacheTopologyRequest,hard:string)=>Promise<void>){
  const root=await mkdtemp(join(tmpdir(),'pb-cache-topology-test-')),hard=join(root,'.local','hardened'),names=restoreOperationNames(op);
  try{
    await mkdir(hard,{recursive:true,mode:0o700});
    await withActualRuntimeLockLease(root,async lease=>{
      for(const dir of ['backups',names.stage,names.preserved,'.full-restore-journal'])await mkdir(join(hard,dir),{mode:0o700});
      for(const parent of [hard,join(hard,names.preserved)])for(const name of Object.values(restoreRootNames)){
        await mkdir(join(parent,name),{mode:0o700});await writeFile(join(parent,name,'synthetic.json'),'{}',{mode:0o600});
      }
      const handles:FileHandle[]=[];
      try{
        const parents=await openMaintenanceParents(root,lease,handles),liveAnchors=await openFixedRestoreRoots(parents.hardened,handles);
        const stage=await privateDirectory(join(hard,names.stage),join(hard,names.stage),handles),preserved=await privateDirectory(join(hard,names.preserved),join(hard,names.preserved),handles);
        const oldAnchors=await openFixedRestoreRoots(preserved,handles),live=await captureFixedRestoreRoots(liveAnchors,parents.hardened.info.dev),old=await captureFixedRestoreRoots(oldAnchors,parents.hardened.info.dev);
        const record={phase:'install-verified',operationId:op,ownerBootId:owner,apiBootId:api,install:{preserved:old.witness,stage:{...live.witness,rootIdentity:directoryIdentity(stage.info)}},switchProgress:{hardenedRootIdentity:directoryIdentity(parents.hardened.info),preservedRootIdentity:directoryIdentity(preserved.info),completion:{live:live.witness,preserved:old.witness}}} as unknown as ApprovedRestoreRecord;
        const installedRecordHash=hash('disposable transcript'),prefix='.full-restore-preserved-cache-'+op;
        const common={version:1,kind:'approved-restore-cache-enrollment',operationId:op,ownerBootId:owner,previousApiBootId:api,installedRecordHash,cacheName:'sdk-cache-v1',legacyBefore:live.witness.legacy};
        const bytes=Buffer.from(JSON.stringify({...common,phase:'intent'})+'\n'),intent=cacheMarkerEvidence(prefix+'.intent.json',await writeExclusivePrivateFile(join(hard,prefix+'.intent.json'),bytes),bytes);
        await mkdir(join(hard,'actual-api','sdk-cache-v1'),{mode:0o700});
        const child=await privateDirectory(join(hard,'actual-api','sdk-cache-v1'),join(hard,'actual-api','sdk-cache-v1'),handles),cache=directoryIdentity(child.info);
        const after=await captureFixedRestoreRoots(liveAnchors,parents.hardened.info.dev),legacyAfter=after.witness.legacy;
        const createdBytes=Buffer.from(JSON.stringify({...common,phase:'created',intentHash:intent.digest,cache,legacyAfter})+'\n');
        const created=cacheMarkerEvidence(prefix+'.created.json',await writeExclusivePrivateFile(join(hard,prefix+'.created.json'),createdBytes),createdBytes);
        await parents.hardened.handle.sync();
        await fn(root,lease,{record,installedRecordHash,beforeLegacy:live.trees.legacy,observation:{intent,created,cache,legacyAfter}},hard);
      }finally{await closeRotationHandles(handles);}
    });
  }finally{await rm(root,{recursive:true,force:true});}
}
describe.skipIf(process.platform!=='linux')('fixed cache-only topology (synthetic readback, not restoration authority)',()=>{
  it('accepts one exact empty child and rejects same-byte marker replacement and foreign sibling',()=>fixture(async(root,lease,request,hard)=>{
    await verifyRestoreCacheTopology(root,lease,request);
    expect(await readdir(join(hard,'actual-api','sdk-cache-v1'))).toEqual([]);
    const unknown=join(hard,'.backup-stage-unrelated');await mkdir(unknown,{mode:0o700});
    await expect(verifyRestoreCacheTopology(root,lease,request)).rejects.toThrow();await rm(unknown,{recursive:true});
    const {readFile}=await import('node:fs/promises'),marker=join(hard,request.observation.intent.name),same=await readFile(marker);await writeFile(marker,same);
    await expect(verifyRestoreCacheTopology(root,lease,request)).rejects.toThrow();
  }));
});
