import { readdir,rm } from 'node:fs/promises';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { fixture,roots,evidence } from './full-restore-fixture.js';
beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
describe.skipIf(process.platform!=='linux')('dormant actual restore move boundary',()=>{
  it('does not mint preservation, move, result or installed authority without reviewed atomic no-replace runtime',async()=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const names=await readdir(f.hardened),common=[f.root,lease,{},{},{},{},{}] as const;
      const {assertApprovedRestorePreservationOpen,assertApprovedRestoreRootMoveIntent,assertApprovedRestoreRootMoveResult,
        assertApprovedRestoreCompletedSwitch,prepareApprovedRestorePreservation,prepareApprovedRestoreRootMove,executeApprovedRestoreRootMove,prepareApprovedRestoreCompletedSwitch,assertApprovedRestorePreservationScope}=await import('../../../scripts/approved-restore-root-move.js');
      await expect(prepareApprovedRestorePreservation(...([f.root,lease,common[2],common[3],common[4],common[5]] as const),{})).rejects.toThrow('atomic no-replace');
      await expect(prepareApprovedRestoreRootMove(...common,{})).rejects.toThrow('atomic no-replace');
      await expect(executeApprovedRestoreRootMove(...common,{},{})).rejects.toThrow('atomic no-replace');
      await expect(prepareApprovedRestoreCompletedSwitch(...common,{})).rejects.toThrow('atomic no-replace');
      await expect(assertApprovedRestorePreservationScope(...common)).rejects.toThrow('atomic no-replace');
      await expect(assertApprovedRestorePreservationOpen(...common)).rejects.toThrow('atomic no-replace');
      await expect(assertApprovedRestoreRootMoveIntent(...common,{})).rejects.toThrow('atomic no-replace');
      await expect(assertApprovedRestoreRootMoveResult(...common,{},{})).rejects.toThrow('atomic no-replace');
      await expect(assertApprovedRestoreCompletedSwitch(...common,{})).rejects.toThrow('atomic no-replace');
      expect(await readdir(f.hardened)).toEqual(names);expect(await evidence(f)).toEqual(before);
    });
  });
});
