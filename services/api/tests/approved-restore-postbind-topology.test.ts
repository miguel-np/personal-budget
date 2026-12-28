import {describe,expect,it} from 'vitest';
import type {RestoreApiPrebindScope} from '../../../scripts/approved-restore-api-prebind.js';
import {prepareApprovedRestorePostbindTopology,readApprovedRestorePostbindTopologyBaseline} from '../../../scripts/approved-restore-postbind-topology.js';
describe('exact prebind topology boundary',()=>{
 it('refuses forged prebind/opaque witness before any filesystem read',async()=>{
  const scope=['/not-an-approved-installation',...Array.from({length:14},()=>({}))] as unknown as RestoreApiPrebindScope;
  await expect(prepareApprovedRestorePostbindTopology(...scope,{})).rejects.toThrow();
  expect(()=>readApprovedRestorePostbindTopologyBaseline(scope,{},{})).toThrow();
 });
});
