import { readdir,rm } from 'node:fs/promises';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { prepareSyntheticFullRestorePreview } from '../../../scripts/full-restore-preflight.js';
import { fixture,roots,evidence,archiveName } from './full-restore-fixture.js';

beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
describe.skipIf(process.platform!=='linux')('approved retained restore stage boundary',()=>{
  it('rejects ordinary lease, synthetic confirmation and forged stage proof without creating plaintext',async()=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const names=await readdir(f.hardened);
      const {confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const {prepareApprovedRestoreStagedPlan,assertApprovedRestoreStagedPlan}=await import('../../../scripts/approved-restore-retained-stage.js');
      await expect(prepareApprovedRestoreStagedPlan(f.root,lease,confirmation,{},{})).rejects.toThrow();
      await expect(assertApprovedRestoreStagedPlan(f.root,lease,confirmation,{},{},{})).rejects.toThrow();
      expect(await readdir(f.hardened)).toEqual(names);expect(await evidence(f)).toEqual(before);
    });
  });
});
