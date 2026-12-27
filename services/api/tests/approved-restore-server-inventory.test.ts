import { createHash } from 'node:crypto';
import { mkdtemp,mkdir,writeFile,rm,symlink,rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach,describe,expect,it,vi } from 'vitest';
import { ActualBudgetAdapter,inspectRestoreServerFileIds,type ActualApiContract,type ActualRemoteBudgetRecord } from '@personal-budget/actual-adapter';
import type * as ActualAdapterNamespace from '@personal-budget/actual-adapter';
import { BudgetContextManager } from '../src/budget-context.js';

const mockContract=vi.hoisted(()=>({current:undefined as ActualApiContract|undefined,constructed:0}));
vi.mock('@personal-budget/actual-adapter',async(importOriginal)=>{
  const actual=await importOriginal<typeof ActualAdapterNamespace>();
  return {...actual,createActualApiContract:()=>{
    if(!mockContract.current)throw Error('Missing synthetic SDK fixture');
    mockContract.constructed++;return mockContract.current;
  }};
});

const first={fileId:'11111111-1111-4111-8111-111111111111',groupId:'22222222-2222-4222-8222-222222222222',name:'Synthetic A',deleted:false,encryptKeyId:null};
const other={fileId:'33333333-3333-4333-8333-333333333333',groupId:'44444444-4444-4444-8444-444444444444',name:'Synthetic B',deleted:false,encryptKeyId:null};
const key=(id:string)=>createHash('sha256').update('personal-budget:actual:').update(id,'utf8').digest('hex');
const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});

async function fixture(rows:readonly ActualRemoteBudgetRecord[],second=rows){
  const root=await mkdtemp(join(tmpdir(),'pb-restore-inventory-'));roots.push(root);
  const cache=join(root,'new-private-cache'),state=join(root,'state'),legacy=join(root,'legacy');
  await Promise.all([cache,state,legacy].map(path=>mkdir(path,{mode:0o700})));
  const api={
    init:vi.fn(async()=>undefined),shutdown:vi.fn(async()=>undefined),shutdownWithoutBudgetSync:vi.fn(async()=>undefined),
    downloadBudget:vi.fn(async()=>undefined),sync:vi.fn(async()=>undefined),
    verifySingleUserServer:vi.fn(async()=>undefined),
    getRemoteBudgets:vi.fn(async()=>second).mockResolvedValueOnce(rows),
    getBudgets:vi.fn(async()=>[{id:'old-cache',cloudFileId:first.fileId,groupId:first.groupId,name:'Stale local metadata'}]),
  };
  mockContract.current=api as unknown as ActualApiContract;mockContract.constructed=0;
  const make=(budgetId?:string,dir=cache)=>new ActualBudgetAdapter({
    serverURL:'http://127.0.0.1:5006',password:'synthetic-fixture-only',dataDir:dir,...(budgetId?{budgetId}:{}),
  },api as unknown as ActualApiContract);
  const manager=new BudgetContextManager({
    serverURL:'http://127.0.0.1:5006',password:'synthetic-fixture-only',cacheDirectory:cache,stateDirectory:state,legacyStateDirectory:legacy,
    initialBudgetId:other.groupId,createAdapter:make,
  });
  return {root,cache,state,legacy,api,manager,make};
}

describe('restore inventory platform boundary',()=>{
  it.each(['win32','darwin'] as const)('rejects unsupported %s before constructing or opening the SDK',async(platform)=>{
    const {manager,api,cache}=await fixture([first]);
    const descriptor=Object.getOwnPropertyDescriptor(process,'platform')!;
    try{
      Object.defineProperty(process,'platform',{...descriptor,value:platform});
      await expect(manager.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
      expect(mockContract.constructed).toBe(0);
      await expect(inspectRestoreServerFileIds({serverURL:'http://127.0.0.1:5006',password:'synthetic-fixture-only',dataDir:cache},api as unknown as ActualApiContract)).rejects.toThrow();
      for(const call of Object.values(api))expect(call).not.toHaveBeenCalled();
      expect(manager.hasActiveBudget).toBe(false);
    }finally{Object.defineProperty(process,'platform',descriptor);}
  });
  it('does not repurpose an initializing ordinary manager on any platform',async()=>{
    const ordinary=await fixture([first]);
    const initializing=ordinary.manager.initialize();
    await expect(ordinary.manager.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
    await initializing;
    expect(ordinary.api.getRemoteBudgets).not.toHaveBeenCalled();
    await ordinary.manager.close();
  });
});

// Positive proof requires real Linux UID/GID, private mode, inode and rename
// semantics. Unsupported platforms have a separate explicit negative contract.
describe.skipIf(process.platform!=='linux')('dormant verified restored server inventory (Linux)',()=>{
  it('only proposes exact former key from two positive server reads, without loading or syncing',async()=>{
    const {manager,api}=await fixture([first,other],[other,first]);
    expect(await manager.inspectRestoredBudgetSelection(key(first.fileId))).toEqual({
      inventoryKeys:[key(first.fileId),key(other.fileId)].sort(),selection:{kind:'require-previous',key:key(first.fileId)},
    });
    expect(manager.getActiveBudgetKey()).toBeNull();
    expect(manager.listBudgets()).toEqual([]);
    expect(manager.getActivationRevision()).toBe(0);
    expect(api.verifySingleUserServer).toHaveBeenCalledTimes(2);
    expect(api.getRemoteBudgets).toHaveBeenCalledTimes(2);
    expect(api.getBudgets).not.toHaveBeenCalled();
    expect(api.downloadBudget).not.toHaveBeenCalled();
    expect(api.sync).not.toHaveBeenCalled();
    expect(api.shutdown).not.toHaveBeenCalled();
    expect(api.shutdownWithoutBudgetSync).toHaveBeenCalledOnce();
    await expect(manager.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
    await expect(manager.refreshBudgets()).rejects.toThrow();
    expect(api.downloadBudget).not.toHaveBeenCalled();
  });
  it.each([{rows:[other]},{rows:[]}])('requires explicit selection when former absent: %j',async({rows})=>{
    const {manager,api}=await fixture(rows);
    expect(await manager.inspectRestoredBudgetSelection(key(first.fileId))).toEqual({
      inventoryKeys:rows.map(row=>key(row.fileId)).sort(),selection:{kind:'selection-required'},
    });
    expect(manager.hasActiveBudget).toBe(false);
    expect(api.getBudgets).not.toHaveBeenCalled();
    expect(api.downloadBudget).not.toHaveBeenCalled();
    expect(api.sync).not.toHaveBeenCalled();
  });
  it('rejects stale retained cache and shared legacy/cache or symlink before opening SDK',async()=>{
    const {manager,cache,api,legacy,state,make,root}=await fixture([first]);
    await writeFile(join(cache,'stale-metadata.json'),'synthetic');
    await expect(manager.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
    const shared=new BudgetContextManager({serverURL:'http://127.0.0.1:5006',cacheDirectory:legacy,stateDirectory:state,legacyStateDirectory:legacy,createAdapter:make});
    await expect(shared.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
    const alias=join(root,'cache-alias');await symlink(legacy,alias);
    const linked=new BudgetContextManager({serverURL:'http://127.0.0.1:5006',cacheDirectory:alias,stateDirectory:state,legacyStateDirectory:legacy,createAdapter:make});
    await expect(linked.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
    expect(api.init).not.toHaveBeenCalled();
    expect(api.getRemoteBudgets).not.toHaveBeenCalled();
  });
  it('does not return a replaced cache as evidence',async()=>{
    const {manager,api,cache,root}=await fixture([first]);
    api.getRemoteBudgets.mockImplementationOnce(async()=>{
      await rename(cache,join(root,'retained-cache'));
      await mkdir(cache,{mode:0o700});
      return [first];
    });
    await expect(manager.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
    expect(api.downloadBudget).not.toHaveBeenCalled();
    expect(api.sync).not.toHaveBeenCalled();
    expect(api.shutdownWithoutBudgetSync).toHaveBeenCalledOnce();
  });
  it('refuses success when guarded shutdown fails or replaces the observed cache',async()=>{
    const failed=await fixture([first]);
    failed.api.shutdownWithoutBudgetSync.mockRejectedValueOnce(Error('synthetic shutdown failure'));
    await expect(failed.manager.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
    expect(failed.api.shutdown).not.toHaveBeenCalled();
    const moved=await fixture([first]);
    moved.api.shutdownWithoutBudgetSync.mockImplementationOnce(async()=>{
      await rename(moved.cache,join(moved.root,'retained-cache'));
      await mkdir(moved.cache,{mode:0o700});
    });
    await expect(moved.manager.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
    expect(moved.api.downloadBudget).not.toHaveBeenCalled();
    expect(moved.api.sync).not.toHaveBeenCalled();
  });
  it('rejects changed, duplicate, deleted, capped, malformed and failed inventory without normal fallback',async()=>{
    for(const [initial,second] of [
      [[first],[other]],[[first,first],[first,first]],[[first,{...other,groupId:first.groupId}],[first,{...other,groupId:first.groupId}]],
      [[{...first,deleted:true}],[{...first,deleted:true}]],[[{...first,fileId:'malformed'}],[{...first,fileId:'malformed'}]],
      [Array(1000).fill(first),Array(1000).fill(first)],
    ] as readonly (readonly [readonly ActualRemoteBudgetRecord[],readonly ActualRemoteBudgetRecord[]])[]){
      const {manager,api}=await fixture(initial,second);
      await expect(manager.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
      expect(api.getBudgets).not.toHaveBeenCalled();expect(api.downloadBudget).not.toHaveBeenCalled();expect(api.sync).not.toHaveBeenCalled();
      expect(manager.hasActiveBudget).toBe(false);
    }
    const {manager,api}=await fixture([first]);
    api.verifySingleUserServer.mockRejectedValueOnce(Error('unauthorized synthetic'));
    await expect(manager.inspectRestoredBudgetSelection(key(first.fileId))).rejects.toThrow();
    expect(api.getRemoteBudgets).not.toHaveBeenCalled();
    expect(api.shutdownWithoutBudgetSync).toHaveBeenCalledOnce();
  });
});
