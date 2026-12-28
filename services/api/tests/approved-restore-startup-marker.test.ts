import {describe,expect,it} from 'vitest';
import type {StartupMarkerScope} from '../../../scripts/approved-restore-startup-transition.js';
import {prepareApprovedRestoreStartupMarker,assertApprovedRestoreStartupMarker,prepareApprovedRestoreRestartAdmission,assertApprovedRestoreRestartAdmission} from '../../../scripts/approved-restore-startup-marker.js';
describe('actual private startup marker boundary',()=>{
  it('rejects invented transition, marker and admission without filesystem effect',async()=>{
    const scope=['/not-an-approved-installation',{},{},{},{},{},{},{},{},{}] as unknown as StartupMarkerScope;
    await expect(prepareApprovedRestoreStartupMarker(...scope)).rejects.toThrow();
    await expect(assertApprovedRestoreStartupMarker(...scope,{})).rejects.toThrow();
    await expect(prepareApprovedRestoreRestartAdmission(...scope,{})).rejects.toThrow();
    await expect(assertApprovedRestoreRestartAdmission(...scope,{},{})).rejects.toThrow();
  });
});
