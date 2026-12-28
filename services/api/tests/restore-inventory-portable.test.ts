import { expect, it, vi } from 'vitest';
import { normalizeRestoreInventory, readVerifiedRestoreInventory, type ActualApiContract } from '@personal-budget/actual-adapter';
const a={fileId:'11111111-1111-4111-8111-111111111111',groupId:'22222222-2222-4222-8222-222222222222',name:'Synthetic A',deleted:false,encryptKeyId:null};
const b={fileId:'33333333-3333-4333-8333-333333333333',groupId:'44444444-4444-4444-8444-444444444444',name:'Synthetic B',deleted:false,encryptKeyId:null};

function fixture(){
  const api={verifySingleUserServer:vi.fn(async()=>undefined),getRemoteBudgets:vi.fn(async()=>[b,a]).mockResolvedValueOnce([a,b]),
    getBudgets:vi.fn(),downloadBudget:vi.fn(),sync:vi.fn(),init:vi.fn(),shutdown:vi.fn()};
  return {api,contract:api as unknown as ActualApiContract};
}
function assertNoSelection(f:ReturnType<typeof fixture>){
  expect(f.api.getBudgets).not.toHaveBeenCalled();expect(f.api.downloadBudget).not.toHaveBeenCalled();expect(f.api.sync).not.toHaveBeenCalled();
  expect(f.api.init).not.toHaveBeenCalled();expect(f.api.shutdown).not.toHaveBeenCalled();
}
it('verified remote metadata permits only exact positive inventory, independently of local filesystem support',async()=>{
  const f=fixture();
  expect(await readVerifiedRestoreInventory(f.contract)).toEqual([a,b]);
  expect(f.api.verifySingleUserServer).toHaveBeenCalledTimes(2);expect(f.api.getRemoteBudgets).toHaveBeenCalledTimes(2);
  assertNoSelection(f);
  expect(normalizeRestoreInventory([])).toEqual([]);
  expect(normalizeRestoreInventory([{...a,encryptKeyId:'encrypted-metadata-only'}])).toMatchObject([{encryptKeyId:'encrypted-metadata-only'}]);
});
it('strict remote catalog rejects duplicate, deleted, capped, malformed and unknown metadata',()=>{
  for(const rows of [null,[a,a],[a,{...b,groupId:a.groupId}],[{...a,deleted:true}],[{...a,fileId:'bad'}],[{...a,name:''}],[{...a,extra:'private'}],Array.from({length:1000},()=>a)]){
    expect(()=>normalizeRestoreInventory(rows)).toThrow('Restored server inventory could not be verified.');
  }
});
it('remote metadata failures never fall back to ordinary merged inventory',async()=>{
  const f=fixture();
  const {verifySingleUserServer:verifier,...withoutVerifier}=f.contract;
  const {getRemoteBudgets:remote,...withoutRemote}=f.contract;
  expect(verifier).toBeTypeOf('function');expect(remote).toBeTypeOf('function');
  await expect(readVerifiedRestoreInventory(withoutVerifier)).rejects.toThrow();
  await expect(readVerifiedRestoreInventory(withoutRemote)).rejects.toThrow();
  f.api.verifySingleUserServer.mockRejectedValueOnce(Error('private path'));
  await expect(readVerifiedRestoreInventory(f.contract)).rejects.toThrow('Restored server inventory could not be verified.');
  f.api.getRemoteBudgets.mockResolvedValueOnce([a]).mockResolvedValueOnce([b]);
  await expect(readVerifiedRestoreInventory(f.contract)).rejects.toThrow();
  f.api.getRemoteBudgets.mockRejectedValueOnce(Error('private path'));
  await expect(readVerifiedRestoreInventory(f.contract)).rejects.toThrow('Restored server inventory could not be verified.');
  assertNoSelection(f);
});
