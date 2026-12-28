import { readdir,rm } from 'node:fs/promises';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { fixture,roots,evidence } from './full-restore-fixture.js';
beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
describe.skipIf(process.platform!=='linux')('dormant actual restore move boundary',()=>{
  it('rejects forged operation, journal, preservation and result proofs before native execution',async()=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const names=await readdir(f.hardened),common=[f.root,lease,{},{},{},{},{}] as const;
      const {assertApprovedRestorePreservationOpen,assertApprovedRestoreRootMoveIntent,assertApprovedRestoreRootMoveResult,
        assertApprovedRestoreCompletedSwitch,prepareApprovedRestorePreservation,prepareApprovedRestoreRootMove,executeApprovedRestoreRootMove,prepareApprovedRestoreCompletedSwitch,assertApprovedRestorePreservationScope}=await import('../../../scripts/approved-restore-root-move.js');
      await expect(prepareApprovedRestorePreservation(...([f.root,lease,common[2],common[3],common[4],common[5]] as const),{})).rejects.toThrow('Unconfirmed approved restore review');
      await expect(prepareApprovedRestoreRootMove(...common,{})).rejects.toThrow('Exact approved restore move authority unavailable');
      await expect(executeApprovedRestoreRootMove(...common,{},{})).rejects.toThrow('Unconfirmed approved full-restore journal');
      await expect(prepareApprovedRestoreCompletedSwitch(...common,{})).rejects.toThrow('Exact approved restore move authority unavailable');
      await expect(assertApprovedRestorePreservationScope(...common)).rejects.toThrow('Exact approved restore move authority unavailable');
      await expect(assertApprovedRestorePreservationOpen(...common)).rejects.toThrow('Exact approved restore move authority unavailable');
      await expect(assertApprovedRestoreRootMoveIntent(...common,{})).rejects.toThrow('Exact approved restore move authority unavailable');
      await expect(assertApprovedRestoreRootMoveResult(...common,{},{})).rejects.toThrow('Exact approved native restore result unavailable');
      await expect(assertApprovedRestoreCompletedSwitch(...common,{})).rejects.toThrow('Exact completed physical restore unavailable');
      expect(await readdir(f.hardened)).toEqual(names);expect(await evidence(f)).toEqual(before);
    });
  });
});
