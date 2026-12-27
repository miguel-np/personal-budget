import { writeFileSync } from 'node:fs';
import { readFile,rm,writeFile,type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { openFixedArchivePair,observeFixedArchiveReadback,openHeldArchivePair,verifyHeldArchivePair } from '../../../scripts/canonical-archive-source.js';
import { openMaintenanceParents,privateDirectory,fdPath,closeRotationHandles } from '../../../scripts/maintenance-rotation-files.js';
import { resolveApprovedRuntimeForHost } from '../../../scripts/actual-runtime-preflight.js';
import { encryptBackupFile } from '../../../scripts/backup-encryption.js';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import { archiveName,fixture,roots,hash } from './full-restore-fixture.js';

beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const safetyName='personal-budget-20261226T140000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c15.tar.gz.enc';

describe.skipIf(process.platform!=='linux')('held exact selected and safety archive readbacks',()=>{
  it('detects selected metadata drift during the last safety byte read with both descriptors still held',async()=>{
    const f=await fixture('installation'),safety=join(f.backups,safetyName),key=await readFile(f.keyFile);
    try{
      await encryptBackupFile(join(f.root,'fixture-source','fixture.tar.gz'),safety,key);
      await writeFile(safety+'.sha256',checksumSidecarContents(safetyName,hash(await readFile(safety))),{mode:0o600});
    }finally{key.fill(0);}
    await withActualRuntimeLockLease(f.root,async lease=>{
      const handles:FileHandle[]=[];
      try{
        const parents=await openMaintenanceParents(f.root,lease,handles);
        const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),f.backups,handles);
        const runtime=await resolveApprovedRuntimeForHost(f.root);
        async function expected(name:string){
          const files=await openFixedArchivePair(parents,backups,name,BigInt(Number.MAX_SAFE_INTEGER),handles);
          return {name,expected:await observeFixedArchiveReadback(parents,backups,[files.archive,files.sidecar,files.key],name,runtime,f.manifestHash)};
        }
        const selected=await expected(archiveName),current=await expected(safetyName);
        const pair=await openHeldArchivePair(parents,backups,selected,current,handles);
        await verifyHeldArchivePair(parents,backups,pair,runtime);
        const original=await readFile(f.archive),safetyHandle=pair[1].files[0]!.handle;
        const createReadStream=safetyHandle.createReadStream.bind(safetyHandle);
        let changed=false;
        vi.spyOn(safetyHandle,'createReadStream').mockImplementation(options=>{
          changed=true;writeFileSync(f.archive,original);
          return createReadStream(options);
        });
        await expect(verifyHeldArchivePair(parents,backups,pair,runtime)).rejects.toThrow();
        expect(changed).toBe(true);
        expect(await readFile(f.archive)).toEqual(original);
      }finally{vi.restoreAllMocks();await closeRotationHandles(handles);}
    });
  });
});
