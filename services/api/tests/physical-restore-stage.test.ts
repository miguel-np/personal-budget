import { writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir,readFile,rm,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileHandle } from 'node:fs/promises';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { HARDENED_IMAGE,HARDENED_MARKER } from '../../../scripts/actual-runtime-provenance.js';
import { extractAndValidateBackup } from '../../../scripts/backup-bundle-validation.js';
import { closeRotationHandles,fdPath,openMaintenanceParents,privateDirectory } from '../../../scripts/maintenance-rotation-files.js';
import { openFixedArchivePair,observeFixedArchiveReadback,openHeldArchivePair,verifyHeldArchivePair } from '../../../scripts/canonical-archive-source.js';
import { resolveApprovedRuntimeForHost } from '../../../scripts/actual-runtime-preflight.js';
import { encryptBackupFile } from '../../../scripts/backup-encryption.js';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import { captureRestoreRoot } from '../../../scripts/restore-tree-witness.js';
import { observeFixedRestoreRoots,restoreOperationNames,physicalTreeWitness } from '../../../scripts/restore-physical-roots.js';
import { fixture,roots,evidence,partition,archiveName,hash } from './full-restore-fixture.js';

const operation='c0d3d5c1-c734-41aa-b098-0f76e3888c11';
const cachedBudget='stale-local-budget',cachedMetadata=JSON.stringify({groupId:'same-restored-group',cloudFileId:'same-restored-file',budgetName:'Synthetic stale budget'});
beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.restoreAllMocks();vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
async function fixtureStage(test:(args:{f:Awaited<ReturnType<typeof fixture>>;lease:unknown;scratch:Awaited<ReturnType<typeof privateDirectory>>;extracted:Awaited<ReturnType<typeof extractAndValidateBackup>>;prior:Awaited<ReturnType<typeof observeFixedRestoreRoots>>})=>Promise<void>, attachment?:'v1'|'v2'|'pending'|'corrupt'){
  const f=await fixture('installation-legacy');
  const actual=join(f.hardened,'actual-server-data'),app=join(f.hardened,'app-state'),legacy=join(f.hardened,'actual-api');
  for(const path of [actual,app,legacy])await mkdir(path,{mode:0o700});
  await mkdir(join(app,'budgets','f'.repeat(64)),{recursive:true,mode:0o700});
  await mkdir(join(legacy,'documents'),{mode:0o700});
  await writeFile(join(actual,HARDENED_MARKER),HARDENED_IMAGE+'\n',{mode:0o600});
  await writeFile(join(actual,'old-actual'),'preserve live',{mode:0o600});
  await writeFile(join(app,'unmanaged-app-root'),'preserve app',{mode:0o600});
  await writeFile(join(app,'budgets','f'.repeat(64),'app-preferences.json'),'old budget',{mode:0o600});
  await writeFile(join(legacy,'unmanaged-sdk-cache'),'preserve legacy',{mode:0o600});
  await mkdir(join(legacy,cachedBudget),{mode:0o700});
  await writeFile(join(legacy,cachedBudget,'metadata.json'),cachedMetadata,{mode:0o600});
  await writeFile(join(legacy,cachedBudget,'db.sqlite'),Buffer.from('synthetic stale SDK database'),{mode:0o600});
  await writeFile(join(legacy,cachedBudget,'db.sqlite-wal'),Buffer.from('synthetic post-backup writes'),{mode:0o600});
  await writeFile(join(legacy,'app-preferences.json'),'old preferences',{mode:0o600});
  await writeFile(join(legacy,'documents','old.pdf'),'old documents',{mode:0o600});
  if(attachment){
    const cloudFileId=randomUUID(),syncId=randomUUID(),budgetKey=createHash('sha256').update('personal-budget:actual:').update(cloudFileId).digest('hex');
    const common={id:randomUUID(),status:'completed',budgetKey};
    const marker=attachment==='v1'?{...common,version:1,name:'Synthetic first',currency:'EUR',verifiedRemote:{cloudFileId,syncId,categoryDigest:'a'.repeat(64)}}:
      attachment==='v2'?{...common,version:2,kind:'existing-budget',identity:{cloudFileId,syncId,name:'Synthetic existing'},localId:randomUUID(),currency:'EUR'}:
      attachment==='pending'?{version:2,kind:'existing-budget',id:randomUUID(),status:'pending',budgetKey,identity:{cloudFileId,syncId,name:'Synthetic existing'}}:null;
    await writeFile(join(app,'.first-budget-creation.json'),attachment==='corrupt'?'broken marker':JSON.stringify(marker)+'\n',{mode:0o600});
  }

  await withActualRuntimeLockLease(f.root,async lease=>{
    const handles:FileHandle[]=[];
    try{
      const prior=await observeFixedRestoreRoots(f.root,lease,operation);
      const path=join(f.hardened,restoreOperationNames(operation).stage);
      await mkdir(path,{mode:0o700});
      const scratch=await privateDirectory(path,path,handles);
      const key=await readFile(f.keyFile);
      let extracted:Awaited<ReturnType<typeof extractAndValidateBackup>>;
      try{extracted=await extractAndValidateBackup(f.root,f.archive,key,scratch.canonical,true);}finally{key.fill(0);}
      await test({f,lease,scratch,extracted,prior});
    }finally{await closeRotationHandles(handles);}
  });
}
describe.skipIf(process.platform!=='linux')('physically preserved private full restore stage',()=>{
  it.each(['v2','pending','corrupt'] as const)('refuses unsupported %s initial-budget marker before staging or replacing roots',async attachment=>{
    await fixtureStage(async({f,lease,scratch,extracted,prior})=>{
      const marker=join(f.hardened,'app-state','.first-budget-creation.json');const old=await readFile(marker);const before=await evidence(f);
      const {buildPhysicalRestoreStage}=await import('../../../scripts/physical-restore-stage.js');
      await expect(buildPhysicalRestoreStage(f.root,lease,operation,scratch,extracted,f.manifestHash,prior)).rejects.toThrow(/initial budget intent/iu);
      await expect(readFile(join(scratch.canonical,'staged-app','.first-budget-creation.json'))).rejects.toThrow();
      expect(await readFile(marker)).toEqual(old);expect(await evidence(f)).toEqual(before);
      expect(await readFile(join(f.hardened,'actual-server-data','old-actual'),'utf8')).toBe('preserve live');
    },attachment);
  });
  it('preserves exactly the compatible completed v1 initial-budget marker during the private stage',async()=>{
    await fixtureStage(async({f,lease,scratch,extracted,prior})=>{
      const marker=join(f.hardened,'app-state','.first-budget-creation.json');const old=await readFile(marker);
      const {buildPhysicalRestoreStage}=await import('../../../scripts/physical-restore-stage.js');
      await buildPhysicalRestoreStage(f.root,lease,operation,scratch,extracted,f.manifestHash,prior);
      expect(await readFile(join(scratch.canonical,'staged-app','.first-budget-creation.json'))).toEqual(old);
      expect(await readFile(marker)).toEqual(old);
    },'v1');
  });

  it('stages only selected legacy state, never reuses prior SDK cache, preserves entire originals',async()=>{
    await fixtureStage(async({f,lease,scratch,extracted,prior})=>{
      const before=await evidence(f);
      const {buildPhysicalRestoreStage}=await import('../../../scripts/physical-restore-stage.js');
      const stage=await buildPhysicalRestoreStage(f.root,lease,operation,scratch,extracted,f.manifestHash,prior);
      expect(stage.actual.identity.ino).not.toBe(prior.actual.identity.ino);
      expect(stage.appState.identity.ino).not.toBe(prior.appState.identity.ino);
      expect(stage.legacy.identity.ino).not.toBe(prior.legacy.identity.ino);
      expect(stage.rootIdentity.ino).toBe(String(scratch.info.ino));
      expect(await readFile(join(scratch.canonical,'staged-app','unmanaged-app-root'),'utf8')).toBe('preserve app');
      await expect(readFile(join(scratch.canonical,'staged-legacy','unmanaged-sdk-cache'))).rejects.toThrow();
      for(const name of ['metadata.json','db.sqlite','db.sqlite-wal']){
        await expect(readFile(join(scratch.canonical,'staged-legacy',cachedBudget,name))).rejects.toThrow();
      }
      expect(await readFile(join(f.hardened,'actual-api',cachedBudget,'metadata.json'),'utf8')).toBe(cachedMetadata);
      expect(await readFile(join(f.hardened,'actual-api',cachedBudget,'db.sqlite-wal'),'utf8')).toBe('synthetic post-backup writes');
      expect(await readFile(join(f.hardened,'actual-api','unmanaged-sdk-cache'),'utf8')).toBe('preserve legacy');
      expect(await readFile(join(scratch.canonical,'staged-actual','nested','binary'))).toEqual(Buffer.from([0,1,2,255]));
      expect(await readFile(join(scratch.canonical,'staged-app','budgets',partition,'app-preferences.json'),'utf8')).toContain('dark');
      await expect(readFile(join(scratch.canonical,'staged-app','budgets','f'.repeat(64),'app-preferences.json'))).rejects.toThrow();
      expect(JSON.parse(await readFile(join(scratch.canonical,'staged-legacy','app-preferences.json'),'utf8'))).toEqual({theme:'light'});
      expect(await readFile(join(scratch.canonical,'staged-legacy','documents','c0d3d5c1-c734-41aa-b098-0f76e3888c13.pdf'),'utf8')).toContain('Selected synthetic legacy document');
      await expect(readFile(join(scratch.canonical,'staged-legacy','documents','old.pdf'))).rejects.toThrow();
      expect(await readFile(join(f.hardened,'actual-server-data','old-actual'),'utf8')).toBe('preserve live');
      expect(await readFile(join(f.hardened,'app-state','budgets','f'.repeat(64),'app-preferences.json'),'utf8')).toBe('old budget');
      expect(await readFile(join(f.hardened,'actual-api','documents','old.pdf'),'utf8')).toBe('old documents');
      expect(await evidence(f)).toEqual(before);
    });
  });
  it.each(['cached-budget','documents-metadata','unknown-file','managed-directory'])('rejects a non-pristine legacy stage even if its unsafe bytes match the supplied witness: %s',async kind=>{
    await fixtureStage(async({f,lease,scratch,extracted,prior})=>{
      const {buildPhysicalRestoreStage,recheckPhysicalRestoreStage}=await import('../../../scripts/physical-restore-stage.js');
      const stage=await buildPhysicalRestoreStage(f.root,lease,operation,scratch,extracted,f.manifestHash,prior);
      await rm(extracted.stage,{recursive:true});
      const legacy=join(scratch.canonical,'staged-legacy');
      if(kind==='cached-budget'){
        const directory=join(legacy,'another-sdk-group');await mkdir(directory,{mode:0o700});
        await writeFile(join(directory,'metadata.json'),cachedMetadata,{mode:0o600});
      }
      if(kind==='documents-metadata')await writeFile(join(legacy,'documents','metadata.json'),cachedMetadata,{mode:0o600});
      if(kind==='unknown-file')await writeFile(join(legacy,'arbitrary.cache'),'stale',{mode:0o600});
      if(kind==='managed-directory'){
        await rm(join(legacy,'app-preferences.json'));await mkdir(join(legacy,'app-preferences.json'),{mode:0o700});
        await writeFile(join(legacy,'app-preferences.json','metadata.json'),cachedMetadata,{mode:0o600});
      }
      const handles:FileHandle[]=[];
      try{
        const anchor=await privateDirectory(legacy,legacy,handles);
        const unsafe={...stage,legacy:physicalTreeWitness(await captureRestoreRoot(anchor))};
        await expect(recheckPhysicalRestoreStage(f.root,lease,operation,scratch,prior,unsafe)).rejects.toThrow();
        expect(await readFile(join(f.hardened,'actual-api',cachedBudget,'metadata.json'),'utf8')).toBe(cachedMetadata);
      }finally{await closeRotationHandles(handles);}
    });
  });
  it('requires an exact retained image without extracted plaintext or extra stage files',async()=>{
    await fixtureStage(async({f,lease,scratch,extracted,prior})=>{
      const {buildPhysicalRestoreStage,recheckPhysicalRestoreStage,syncPhysicalRestoreStage}=await import('../../../scripts/physical-restore-stage.js');
      const stage=await buildPhysicalRestoreStage(f.root,lease,operation,scratch,extracted,f.manifestHash,prior);
      await expect(recheckPhysicalRestoreStage(f.root,lease,operation,scratch,prior,stage)).rejects.toThrow();
      // This disposable fixture positively owns its original extraction.
      await rm(extracted.stage,{recursive:true});
      await syncPhysicalRestoreStage(f.root,lease,operation,scratch,prior,stage);
      await recheckPhysicalRestoreStage(f.root,lease,operation,scratch,prior,stage);
      const extra=join(scratch.canonical,'unknown');
      await writeFile(extra,'unexpected retained data',{mode:0o600});
      await expect(recheckPhysicalRestoreStage(f.root,lease,operation,scratch,prior,stage)).rejects.toThrow();
      expect(await readFile(extra,'utf8')).toBe('unexpected retained data');
      await rm(extra);
      const original=join(f.hardened,'app-state','unmanaged-app-root'),bytes=await readFile(original);
      await writeFile(original,bytes);
      await expect(recheckPhysicalRestoreStage(f.root,lease,operation,scratch,prior,stage)).rejects.toThrow();
    });
  });
  it.each(['physical','archive'])('rejects late %s drift with both authenticated archive descriptors still held',async kind=>{
    await fixtureStage(async({f,lease,scratch,extracted,prior})=>{
      const {buildPhysicalRestoreStage,verifyPhysicalStageAndHeldPairFiles}=await import('../../../scripts/physical-restore-stage.js');
      const stage=await buildPhysicalRestoreStage(f.root,lease,operation,scratch,extracted,f.manifestHash,prior);
      await rm(extracted.stage,{recursive:true});
      const safetyName='personal-budget-20261226T140000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c15.tar.gz.enc';
      const safetyPath=join(f.backups,safetyName),key=await readFile(f.keyFile);
      try{
        await encryptBackupFile(join(f.root,'fixture-source','fixture.tar.gz'),safetyPath,key);
        await writeFile(safetyPath+'.sha256',checksumSidecarContents(safetyName,hash(await readFile(safetyPath))),{mode:0o600});
      }finally{key.fill(0);}
      const handles:FileHandle[]=[];
      try{
        const parents=await openMaintenanceParents(f.root,lease,handles);
        const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),f.backups,handles);
        const runtime=await resolveApprovedRuntimeForHost(f.root);
        async function expected(name:string){
          const files=await openFixedArchivePair(parents,backups,name,BigInt(Number.MAX_SAFE_INTEGER),handles);
          return {name,expected:await observeFixedArchiveReadback(parents,backups,[files.archive,files.sidecar,files.key],name,runtime,f.manifestHash)};
        }
        const pair=await openHeldArchivePair(parents,backups,await expected(archiveName),await expected(safetyName),handles);
        await verifyHeldArchivePair(parents,backups,pair,runtime);
        await verifyPhysicalStageAndHeldPairFiles(f.root,lease,operation,scratch,{preserved:prior,stage},pair);
        const original=kind==='physical'?join(f.hardened,'app-state','unmanaged-app-root'):f.archive,bytes=await readFile(original);
        if(kind==='physical'){
          const safetyHandle=pair[1].files[0]!.handle,stream=safetyHandle.createReadStream.bind(safetyHandle);
          let changed=false;
          vi.spyOn(safetyHandle,'createReadStream').mockImplementation(options=>{changed=true;writeFileSync(original,bytes);return stream(options);});
          await verifyHeldArchivePair(parents,backups,pair,runtime);
          expect(changed).toBe(true);
        }else await writeFile(original,bytes);
        await expect(verifyPhysicalStageAndHeldPairFiles(f.root,lease,operation,scratch,{preserved:prior,stage},pair)).rejects.toThrow();
        expect(await readFile(original)).toEqual(bytes);
      }finally{await closeRotationHandles(handles);}
    });
  });
  it('rejects same-byte live root drift after plan instead of using stale physical evidence',async()=>{
    await fixtureStage(async({f,lease,scratch,extracted,prior})=>{
      const file=join(f.hardened,'app-state','unmanaged-app-root'),bytes=await readFile(file);
      await writeFile(file,bytes);
      const before=await evidence(f);
      const {buildPhysicalRestoreStage}=await import('../../../scripts/physical-restore-stage.js');
      await expect(buildPhysicalRestoreStage(f.root,lease,operation,scratch,extracted,f.manifestHash,prior)).rejects.toThrow();
      await expect(readFile(join(scratch.canonical,'staged-app','unmanaged-app-root'))).rejects.toThrow();
      expect(await readFile(file)).toEqual(bytes);expect(await evidence(f)).toEqual(before);
    });
  });
});
