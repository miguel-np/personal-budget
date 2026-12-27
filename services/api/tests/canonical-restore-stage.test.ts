import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { extractAndValidateBackup } from '../../../scripts/backup-bundle-validation.js';
import { closeRotationHandles, openMaintenanceParents, privateDirectory, verifyRotationScope } from '../../../scripts/maintenance-rotation-files.js';
import type { FileHandle } from 'node:fs/promises';
import { fixture, evidence, roots, partition, archiveName, noScratch } from './full-restore-fixture.js';

vi.mock('node:fs/promises',async importOriginal=>{
  const actual=await importOriginal<typeof FsPromises>();
  return {...actual,rename:vi.fn(actual.rename)};
});
const actual=await vi.importActual<typeof FsPromises>('node:fs/promises');
beforeEach(()=>{vi.mocked(rename).mockImplementation(actual.rename);vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{ vi.mocked(rename).mockReset();vi.mocked(rename).mockImplementation(actual.rename);vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true}))); });
describe.skipIf(process.platform!=='linux')('canonical private restored image',()=>{
  async function stagedFixture(test:(f:Awaited<ReturnType<typeof fixture>>,lease:unknown,scratch:Awaited<ReturnType<typeof privateDirectory>>,extracted:Awaited<ReturnType<typeof extractAndValidateBackup>>)=>Promise<void>){
    const f=await fixture('installation');
    await withActualRuntimeLockLease(f.root,async lease=>{
      const handles:FileHandle[]=[];
      try{
        const parents=await openMaintenanceParents(f.root,lease,handles);
        const path=await mkdtemp(join(f.hardened,'.full-restore-review-'));
        const scratch=await privateDirectory(path,path,handles);
        const key=await readFile(f.keyFile);
        let extracted:Awaited<ReturnType<typeof extractAndValidateBackup>>;
        try{extracted=await extractAndValidateBackup(f.root,f.archive,key,scratch.canonical,true);}finally{key.fill(0);}
        await test(f,lease,scratch,extracted);
        await verifyRotationScope(f.root,lease,parents,[scratch]);
      }finally{await closeRotationHandles(handles);}
    });
  }
  it('preserves raw Actual bytes and only migrates the exact allowed statement metadata',async()=>{
    await stagedFixture(async(f,lease,scratch,extracted)=>{
      const before=await evidence(f),path=scratch.canonical;
      const previous=['actual-server-data','app-state','actual-api'].map(name=>join(f.hardened,name));
      for(const location of previous){await mkdir(location,{mode:0o700});await writeFile(join(location,'prior'),'untouched',{mode:0o600});}
      const {verifyCanonicalRestoreStage}=await import('../../../scripts/canonical-restore-stage.js');
      await verifyCanonicalRestoreStage(f.root,lease,scratch,extracted,false,f.manifestHash);
      const actual=join(path,'staged-actual'),app=join(path,'staged-app');
      expect(await readFile(join(actual,'nested','binary'))).toEqual(Buffer.from([0,1,2,255]));
      expect(await readFile(join(actual,'nested','empty'))).toHaveLength(0);
      const migrated=JSON.parse(await readFile(join(app,'budgets','b'.repeat(64),'statement-inbox.json'),'utf8'));
      expect(migrated.entries[0]).toMatchObject({status:'review',needsReview:true});
      expect(migrated.entries[0]).not.toHaveProperty('previewHash');
      expect(migrated.entries[1]).toMatchObject({status:'imported',needsReview:false,previewHash:'f'.repeat(64)});
      expect(JSON.parse(await readFile(join(app,'.legacy-state-owner.json'),'utf8'))).toEqual({version:1,budgetKey:partition});
      expect(await readdir(join(path,'staged-legacy'))).toEqual(['documents']);
      expect(await evidence(f)).toEqual(before);
      for(const location of previous)expect(await readFile(join(location,'prior'),'utf8')).toBe('untouched');
      await expect(verifyCanonicalRestoreStage(f.root,lease,scratch,extracted,false,f.manifestHash)).rejects.toThrow();
    });
  });
  it.each(['actual','application','manifest'])('rejects tampered staged %s while preserving the encrypted source',async kind=>{
    await stagedFixture(async(f,lease,scratch,extracted)=>{
      const before=await evidence(f);
      const {verifyCanonicalRestoreStage}=await import('../../../scripts/canonical-restore-stage.js');
      let changed=false;
      vi.mocked(rename).mockImplementation(async(source,target)=>{
        await actual.rename(source,target);
        if(kind==='actual'&&String(target).endsWith('/staged-actual')){
          changed=true;await writeFile(join(String(target),'nested','binary'),Buffer.from([0,1,2,254]));
        }
        if(kind==='manifest'&&String(target).endsWith('/staged-app/budgets')){
          changed=true;await writeFile(join(extracted.bundle,'backup-manifest.json'),'tampered');
        }
        if(kind==='application'&&String(target).endsWith('/staged-app/budgets')){
          changed=true;await writeFile(join(String(target),partition,'app-preferences.json'),'tampered');
        }
      });
      await expect(verifyCanonicalRestoreStage(f.root,lease,scratch,extracted,true,f.manifestHash)).rejects.toThrow();
      expect(changed).toBe(true);expect(await evidence(f)).toEqual(before);
    });
  });
  it('reauthenticates and retires the canonical staged image through the fixture-only confirmation',async()=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {prepareSyntheticFullRestorePreview,rehearseSyntheticCanonicalRestoreStage}=await import('../../../scripts/full-restore-preflight.js');
      const {confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      await rehearseSyntheticCanonicalRestoreStage(f.root,lease,confirmation);
      await expect(rehearseSyntheticCanonicalRestoreStage(f.root,lease,confirmation)).rejects.toThrow();
      expect(await evidence(f)).toEqual(before);await noScratch(f);
    });
  });
  it('rejects source ABA during canonical staging and retires only its private scratch',async()=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {prepareSyntheticFullRestorePreview,rehearseSyntheticCanonicalRestoreStage}=await import('../../../scripts/full-restore-preflight.js');
      const {confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      let changed=false;
      vi.mocked(rename).mockImplementation(async(source,target)=>{
        await actual.rename(source,target);
        if(String(target).endsWith('/staged-app/budgets')){changed=true;await writeFile(f.archive,before[0]!);}
      });
      await expect(rehearseSyntheticCanonicalRestoreStage(f.root,lease,confirmation)).rejects.toThrow();
      expect(changed).toBe(true);expect(await evidence(f)).toEqual(before);await noScratch(f);
    });
  });
  it('cannot stage an approved operation with an ordinary lease and fixture confirmation',async()=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {prepareSyntheticFullRestorePreview,verifyApprovedRestoreStage}=await import('../../../scripts/full-restore-preflight.js');
      const {confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      await expect(verifyApprovedRestoreStage(f.root,lease,confirmation,{},{})).rejects.toThrow();
      expect(await evidence(f)).toEqual(before);await noScratch(f);
    });
  });
  it('rejects pre-existing stage destination without replacing its files',async()=>{
    await stagedFixture(async(f,lease,scratch,extracted)=>{
      const before=await evidence(f),target=join(scratch.canonical,'staged-actual');
      await mkdir(target,{mode:0o700});await writeFile(join(target,'prior'),'untouched',{mode:0o600});
      const {verifyCanonicalRestoreStage}=await import('../../../scripts/canonical-restore-stage.js');
      await expect(verifyCanonicalRestoreStage(f.root,lease,scratch,extracted,false,f.manifestHash)).rejects.toThrow();
      expect(await readFile(join(target,'prior'),'utf8')).toBe('untouched');
      expect(await evidence(f)).toEqual(before);
    });
  });
});
