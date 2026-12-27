import { link, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { HARDENED_IMAGE,HARDENED_MARKER } from '../../../scripts/actual-runtime-provenance.js';
import { fixture,roots,evidence } from './full-restore-fixture.js';

const operation='c0d3d5c1-c734-41aa-b098-0f76e3888c11';
beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
async function liveFixture(){
  const f=await fixture('installation');
  const actual=join(f.hardened,'actual-server-data'),app=join(f.hardened,'app-state'),legacy=join(f.hardened,'actual-api');
  for(const path of [actual,app,legacy])await mkdir(path,{mode:0o700});
  await writeFile(join(actual,HARDENED_MARKER),HARDENED_IMAGE+'\n',{mode:0o600});
  await writeFile(join(actual,'binary'),Buffer.from([0,1,2,255]),{mode:0o600});
  await writeFile(join(app,'unmanaged-app-root'),'private synthetic app',{mode:0o600});
  await writeFile(join(legacy,'unmanaged-sdk-cache'),'private synthetic legacy',{mode:0o600});
  return {f,actual,app,legacy};
}
describe.skipIf(process.platform!=='linux')('fixed physical restore plan readback',()=>{
  it('binds original root inodes, physical bytes and independent content hash without modifying roots',async()=>{
    const {f,actual,app,legacy}=await liveFixture(),encrypted=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {observeFixedRestoreRoots}=await import('../../../scripts/restore-physical-roots.js');
      const first=await observeFixedRestoreRoots(f.root,lease,operation);
      expect(await observeFixedRestoreRoots(f.root,lease,operation)).toEqual(first);
      expect(new Set([first.actual.identity.ino,first.appState.identity.ino,first.legacy.identity.ino]).size).toBe(3);
      expect(first.actual.treeHash).not.toBe(first.actual.contentHash);
      const file=join(app,'unmanaged-app-root'),bytes=await readFile(file);
      await writeFile(file,bytes);
      const changed=await observeFixedRestoreRoots(f.root,lease,operation);
      expect(changed.appState.identity).toEqual(first.appState.identity);
      expect(changed.appState.contentHash).toBe(first.appState.contentHash);
      expect(changed.appState.treeHash).not.toBe(first.appState.treeHash);
      expect(changed.actual).toEqual(first.actual);expect(changed.legacy).toEqual(first.legacy);
      expect(await readFile(join(actual,'binary'))).toEqual(Buffer.from([0,1,2,255]));
      expect(await readFile(join(legacy,'unmanaged-sdk-cache'),'utf8')).toBe('private synthetic legacy');
      expect(await evidence(f)).toEqual(encrypted);
    });
  });
  it.each(['symlink','hardlink','preserved','stage','root-aba'])('rejects unsafe root plan: %s',async kind=>{
    const {f,actual,app,legacy}=await liveFixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {observeFixedRestoreRoots}=await import('../../../scripts/restore-physical-roots.js');
      const first=await observeFixedRestoreRoots(f.root,lease,operation);
      if(kind==='symlink')await symlink(join(actual,'binary'),join(app,'link'));
      if(kind==='hardlink')await link(join(actual,'binary'),join(legacy,'link'));
      if(kind==='preserved')await mkdir(join(f.hardened,'.full-restore-preserved-'+operation),{mode:0o700});
      if(kind==='stage')await mkdir(join(f.hardened,'.full-restore-review-'+operation),{mode:0o700});
      if(kind==='root-aba'){
        await rename(app,app+'.prior');await mkdir(app,{mode:0o700});
        await writeFile(join(app,'unmanaged-app-root'),'private synthetic app',{mode:0o600});
        const replaced=await observeFixedRestoreRoots(f.root,lease,operation);
        expect(replaced.appState.contentHash).toBe(first.appState.contentHash);
        expect(replaced.appState.identity).not.toEqual(first.appState.identity);
        expect(replaced.appState.treeHash).not.toBe(first.appState.treeHash);
      }else await expect(observeFixedRestoreRoots(f.root,lease,operation)).rejects.toThrow();
      expect(await readFile(join(actual,'binary'))).toEqual(Buffer.from([0,1,2,255]));
    });
  });
  it('cannot issue an actual plan or accept a forged proof under an ordinary lease',async()=>{
    const {f}=await liveFixture(),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {prepareApprovedRestoreInstallPlan,assertApprovedRestoreInstallPlanEvidence}=await import('../../../scripts/approved-restore-install-plan.js');
      await expect(prepareApprovedRestoreInstallPlan(f.root,lease,{},{},{})).rejects.toThrow();
      await expect(assertApprovedRestoreInstallPlanEvidence(f.root,lease,{},{},{},{})).rejects.toThrow();
      expect(await evidence(f)).toEqual(before);
    });
  });
});
