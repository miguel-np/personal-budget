import {describe,expect,it,vi} from 'vitest';
import type {ActualApiContract} from '../src/actual-api-contract.js';
import {readRestoreServerFileIds} from '../src/restore-server-inventory.js';
const a={fileId:'11111111-1111-4111-8111-111111111111',groupId:'22222222-2222-4222-8222-222222222222',name:'Synthetic A',deleted:false,encryptKeyId:null};
const b={fileId:'33333333-3333-4333-8333-333333333333',groupId:'44444444-4444-4444-8444-444444444444',name:'Synthetic B',deleted:false,encryptKeyId:null};
function fixture(first:unknown,second:unknown=first){
 return {verifySingleUserServer:vi.fn(async()=>undefined),getRemoteBudgets:vi.fn(async()=>second).mockResolvedValueOnce(first),
  getBudgets:vi.fn(),downloadBudget:vi.fn(),sync:vi.fn()};
}
describe('direct restored remote inventory validation (no platform or SDK session)',()=>{
  it('accepts only two positive authenticated equal inventories; order independent',async()=>{
    const api=fixture([b,a],[a,b]);
    expect(await readRestoreServerFileIds(api as unknown as ActualApiContract)).toEqual([a.fileId,b.fileId]);
    expect(api.verifySingleUserServer).toHaveBeenCalledTimes(2);expect(api.getRemoteBudgets).toHaveBeenCalledTimes(2);
    expect(api.getBudgets).not.toHaveBeenCalled();expect(api.downloadBudget).not.toHaveBeenCalled();expect(api.sync).not.toHaveBeenCalled();
    expect(await readRestoreServerFileIds(fixture([]) as unknown as ActualApiContract)).toEqual([]);
  });
  it.each([
    {first:null},{first:[a,a]},{first:[a,{...b,groupId:a.groupId}]},{first:[{...a,deleted:true}]},
    {first:[{...a,fileId:'BAD'}]},{first:Array(1000).fill(a)},{first:[a],second:[b]},
    {first:[a],second:[{...a,name:'Changed'}]},
  ])('rejects malformed, ambiguous or changed inventory: %j',async({first,second})=>{
    const api=fixture(first,second===undefined?first:second);
    await expect(readRestoreServerFileIds(api as unknown as ActualApiContract)).rejects.toThrow();
    expect(api.getBudgets).not.toHaveBeenCalled();expect(api.downloadBudget).not.toHaveBeenCalled();expect(api.sync).not.toHaveBeenCalled();
  });
  it('refuses missing ADMIN or direct listing and propagates remote failures without fallback',async()=>{
    for(const api of [{getRemoteBudgets:vi.fn()},{verifySingleUserServer:vi.fn()}])await expect(readRestoreServerFileIds(api as unknown as ActualApiContract)).rejects.toThrow();
    const denied=fixture([a]);denied.verifySingleUserServer.mockRejectedValueOnce(Error('synthetic denied'));
    await expect(readRestoreServerFileIds(denied as unknown as ActualApiContract)).rejects.toThrow();expect(denied.getRemoteBudgets).not.toHaveBeenCalled();
    const failed=fixture([a]);failed.getRemoteBudgets.mockRejectedValueOnce(Error('synthetic unavailable'));
    await expect(readRestoreServerFileIds(failed as unknown as ActualApiContract)).rejects.toThrow();expect(failed.getBudgets).not.toHaveBeenCalled();
  });
});
