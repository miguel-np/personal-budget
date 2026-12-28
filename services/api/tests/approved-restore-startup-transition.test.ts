import {describe,expect,it} from 'vitest';
import {assertApprovedRestoreStartupTransition,prepareApprovedRestoreStartupTransition,type StartupTransitionScope} from '../../../scripts/approved-restore-startup-transition.js';
describe('real startup transition authority boundary',()=>{
 it('refuses forged enrollment and startup receipt without touching an installation',async()=>{
  const scope=['/definitely-not-an-approved-runtime',{}, {},{},{},{},{},{},{}] as unknown as StartupTransitionScope;
  await expect(prepareApprovedRestoreStartupTransition(...scope)).rejects.toThrow();
  await expect(assertApprovedRestoreStartupTransition(...scope,{})).rejects.toThrow();
 });
});
