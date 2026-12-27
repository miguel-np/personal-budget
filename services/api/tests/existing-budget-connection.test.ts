import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActualBudgetAdapter, ExistingBudgetCandidate, ExistingBudgetIdentity, ExistingBudgetDownload } from '@personal-budget/actual-adapter';
import { BudgetContextManager } from '../src/budget-context.js';
import { buildApp } from '../src/app.js';
import { connectVerifiedExistingBudget } from '../src/existing-budget-service.js';
import { config } from './app-test-fixtures.js';
const a = {cloudFileId:'11111111-1111-4111-8111-111111111111',syncId:'22222222-2222-4222-8222-222222222222',name:'Existing A'};
const b = {cloudFileId:'33333333-3333-4333-8333-333333333333',syncId:'44444444-4444-4444-8444-444444444444',name:'Existing B'};
const localId='55555555-5555-4555-8555-555555555555';
const cleanup: Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0)) await close()});
async function fixture(legacyAlias=false, name=a.name) {
  const activeIdentity={...a,name};
  const root=await realpath(await mkdtemp(join(tmpdir(),'pb-existing-connection-')));
  const cacheDirectory=join(root,'cache'),stateDirectory=join(root,'state'),legacyStateDirectory=legacyAlias?cacheDirectory:join(root,'legacy');
  await mkdir(legacyStateDirectory,{mode:0o700});
  let opened=false,canonical=false;
  let overrideLocal:readonly ExistingBudgetIdentity[]|undefined;
  let overrideLocalId=localId;
  let stageCurrency:string|null='EUR',canonicalCurrency:string|null='EUR',reopenCurrency:string|null='EUR';
  let candidates:readonly ExistingBudgetCandidate[]=[{...activeIdentity,encrypted:false},{...b,encrypted:true}];
  const events:string[]=[];
  let failAt:''|'stage'|'canonical'|'readback'|'close'='';
  const download=vi.fn(async (identity:ExistingBudgetIdentity,directory:string)=>{
    expect(identity).toEqual(activeIdentity);
    const stage=directory!==cacheDirectory;
    events.push(stage?'stage-download':'canonical-download');
    if(!stage) {
      canonical=true;
      await mkdir(join(directory,localId));
      await writeFile(join(directory,localId,'metadata.json'),'synthetic partial or verified');
      await writeFile(join(directory,localId,'db.sqlite'),'synthetic ledger');
    }
    if(failAt===(stage?'stage':'canonical')) throw new Error('SDK uncertain failure');
    return {...activeIdentity,localId,currency:stage?stageCurrency:canonicalCurrency};
  });
  const createAdapter=(budgetId?:string,directory=cacheDirectory):ActualBudgetAdapter=>{
    if(opened) throw new Error('Singleton overlap');
    opened=true;
    events.push('open:'+(budgetId?'selected':directory===cacheDirectory?'probe':'stage'));
    return {
      isConfigured:!!budgetId, inspectExistingBudgetCandidates:async()=>candidates,
      downloadExistingBudget:(identity:ExistingBudgetIdentity)=>download(identity,directory),
      verifyExistingBudgetReadback:async(identity:ExistingBudgetDownload)=>{
        expect(identity).toMatchObject(activeIdentity);expect(identity.localId).toBe(localId);events.push('selected-readback');
        if(failAt==='readback') throw new Error('wrong loaded budget');
        return {...activeIdentity,localId:overrideLocalId,currency:reopenCurrency};
      },
      verifyExistingLocalCandidate:async()=>({...activeIdentity,localId:overrideLocalId}),
      listLocalBudgets:async()=>overrideLocal??(canonical?[activeIdentity]:[]),
      getSetupInfo:async()=>({activeBudgetName:activeIdentity.name,budgetNameAvailable:true,actualDefaultCurrencyCode:'EUR'}),
      inspectFirstBudgetInventory:async()=>{throw new Error('not empty')},
      closeWithoutBudgetSync:async()=>{events.push('close'); if(failAt==='close'&&directory!==cacheDirectory) throw new Error('unload failed');opened=false},
      close:async()=>{events.push('close');opened=false},
    } as unknown as ActualBudgetAdapter;
  };
  const options={serverURL:'http://127.0.0.1:5006',password:'synthetic',cacheDirectory,stateDirectory,legacyStateDirectory,createAdapter};
  const manager=new BudgetContextManager(options);
  await manager.initialize();
  const app=await buildApp({repository:manager.repository,config:{...config,get actualDataDir(){return manager.getStateDirectory()}},budgetContext:manager,logger:false});
  cleanup.push(async()=>{await app.close();await manager.close().catch(()=>undefined);await rm(root,{recursive:true,force:true})});
  const inventory=()=>app.inject({method:'GET',url:'/api/v1/budgets/existing'});
  const preview=(key:string)=>app.inject({method:'POST',url:'/api/v1/budgets/existing/preview',payload:{key}});
  const commit=(key:string,reviewToken:string)=>app.inject({method:'POST',url:'/api/v1/budgets/existing',payload:{key,reviewToken,confirmed:true}});
  return {manager,app,options,events,download,inventory,preview,commit,changeCandidates:(rows:readonly ExistingBudgetCandidate[])=>{candidates=rows},fail:(value:typeof failAt)=>{failAt=value},overrideLocal:(rows:readonly ExistingBudgetIdentity[])=>{overrideLocal=rows},
    overrideLocalId:(id:string)=>{overrideLocalId=id},overrideCurrency:(phase:'stage'|'canonical'|'reopen',value:string|null)=>{
      if(phase==='stage')stageCurrency=value;else if(phase==='canonical')canonicalCurrency=value;else reopenCurrency=value;
    }};
}
describe('existing budget initial connection',()=>{
  it('derives filesystem authority inside the verified attachment service, not from any caller-selected key',async()=>{
    const f=await fixture(false,'../../not-a-state-path');
    await f.manager.close();
    const identity={...a,name:'../../not-a-state-path'};
    const expectedKey=createHash('sha256').update('personal-budget:actual:').update(identity.cloudFileId,'utf8').digest('hex');
    // No browser key or other path segment is part of the service contract.
    const connected=await connectVerifiedExistingBudget(f.options.createAdapter(),identity,{
      cacheDirectory:f.options.cacheDirectory,stateDirectory:f.options.stateDirectory,
      legacyStateDirectory:f.options.legacyStateDirectory,createAdapter:f.options.createAdapter,
    });
    try {
      expect(connected.key).toBe(expectedKey);
      expect(await readdir(join(f.options.stateDirectory,'budgets'))).toEqual([expectedKey]);
      const marker=JSON.parse(await readFile(join(f.options.stateDirectory,'.first-budget-creation.json'),'utf8'));
      expect(marker).toMatchObject({budgetKey:expectedKey,identity});
      expect(await readFile(join(f.options.stateDirectory,'budgets',expectedKey,'.personal-budget-context.json'),'utf8')).toContain(expectedKey);
      expect(await readdir(f.options.stateDirectory)).not.toContain('not-a-state-path');
    } finally {await connected.adapter.closeWithoutBudgetSync()}
  });
  it('treats a forged opaque selector as a selection error rather than path authority',async()=>{
    const f=await fixture();
    const expectedKey=createHash('sha256').update('personal-budget:actual:').update(a.cloudFileId,'utf8').digest('hex');
    expect((await f.inventory()).json().data[0].key).toBe(expectedKey);
    const token=(await f.preview(expectedKey)).json().data.reviewToken;
    expect((await f.commit('f'.repeat(64),token)).statusCode).toBe(409);
    expect((await f.commit(expectedKey,token)).statusCode).toBe(409);
    expect(f.download).not.toHaveBeenCalled();
    expect(await readdir(f.options.stateDirectory)).toEqual([]);
    expect(f.manager.getStateDirectory()).toBe(join(f.options.stateDirectory,'.unselected'));
  });
  it('only exposes opaque names, requires explicit current review, verifies stage and canonical selection and never replays',async()=>{
    const f=await fixture();
    const before=await f.app.inject({method:'GET',url:'/api/v1/budgets'});
    expect(before.json()).toEqual({data:[],movementContext:null});
    const result=await f.inventory();expect(result.statusCode).toBe(200);
    const [available,encrypted]=result.json().data;
    expect(available).toEqual({key:expect.stringMatching(/^[a-f0-9]{64}$/),name:a.name,encrypted:false});
    expect(encrypted).toEqual({key:expect.stringMatching(/^[a-f0-9]{64}$/),name:b.name,encrypted:true});
    expect(f.download).not.toHaveBeenCalled();expect(f.manager.hasActiveBudget).toBe(false);
    expect((await f.preview(encrypted.key)).statusCode).toBe(409);
    expect((await f.app.inject({method:'POST',url:'/api/v1/budgets/active',payload:{key:available.key}})).statusCode).toBe(400);
    const reviewed=await f.preview(available.key);expect(reviewed.statusCode).toBe(200);
    expect(reviewed.json().data).toEqual({key:available.key,name:a.name,reviewToken:expect.any(String)});
    expect(f.download).not.toHaveBeenCalled();
    const receipt=await f.commit(available.key,reviewed.json().data.reviewToken);expect(receipt.statusCode).toBe(201);
    expect(receipt.json()).toMatchObject({data:{key:available.key,name:a.name,active:true},movementContext:expect.stringMatching(/^[a-f0-9]{64}$/)});
    expect(f.events).toContain('stage-download');expect(f.events).toContain('canonical-download');expect(f.events).toContain('selected-readback');
    expect(f.download).toHaveBeenCalledTimes(2);
    expect((await f.commit(available.key,reviewed.json().data.reviewToken)).statusCode).toBe(409);
    expect(f.manager.hasActiveBudget).toBe(true);
    expect(f.download).toHaveBeenCalledTimes(2);
    expect(await readdir(f.options.cacheDirectory)).toEqual([localId]);
    const canonicalKey=createHash('sha256').update('personal-budget:actual:').update(a.cloudFileId,'utf8').digest('hex');
    expect(available.key).toBe(canonicalKey);
    expect(f.manager.getStateDirectory()).toBe(join(f.options.stateDirectory,'budgets',canonicalKey));
    expect(await readFile(join(f.manager.getStateDirectory(),'.personal-budget-context.json'),'utf8')).toContain(canonicalKey);
    expect(JSON.parse(await readFile(join(f.options.stateDirectory,'.first-budget-creation.json'),'utf8'))).toMatchObject({status:'completed',localId,currency:'EUR'});
    await f.manager.close();
    const restarted=new BudgetContextManager(f.options);
    try {
      await restarted.initialize();
      expect(await restarted.refreshBudgets()).toEqual([{key:available.key,name:a.name,active:false}]);
      expect(restarted.hasActiveBudget).toBe(false);
      expect(f.download).toHaveBeenCalledTimes(2);
      expect(await restarted.switchBudget(available.key)).toMatchObject({key:available.key,active:true});
    } finally {await restarted.close()}
  });
  it('supports the production legacy/cache alias and preserves unknown currency without substituting a default',async()=>{
    const f=await fixture(true);
    for(const phase of ['stage','canonical','reopen'] as const)f.overrideCurrency(phase,null);
    const key=(await f.inventory()).json().data[0].key;
    const token=(await f.preview(key)).json().data.reviewToken;
    const receipt=await f.commit(key,token);expect(receipt.statusCode).toBe(201);
    expect(JSON.parse(await readFile(join(f.options.stateDirectory,'.first-budget-creation.json'),'utf8'))).toMatchObject({status:'completed',localId,currency:null});
  });
  it('does not allow names that cannot be distinguished or a forged opaque key',async()=>{
    const f=await fixture();
    f.changeCandidates([{...a,encrypted:false},{...b,name:a.name,encrypted:false}]);
    const inventory=(await f.inventory()).json().data;
    expect((await f.preview(inventory[0].key)).statusCode).toBe(409);
    expect((await f.preview('d'.repeat(64))).statusCode).toBe(409);
    expect(f.download).not.toHaveBeenCalled();
  });
  it('rejects stale reviewed identity and nonempty local or legacy directories before any download',async()=>{
    const f=await fixture();
    const key=(await f.inventory()).json().data[0].key;
    const token=(await f.preview(key)).json().data.reviewToken;
    f.changeCandidates([{...a,syncId:b.syncId,encrypted:false}]);
    expect((await f.commit(key,token)).statusCode).toBe(409);
    f.changeCandidates([{...a,encrypted:false}]);
    expect((await f.commit(key,token)).statusCode).toBe(409);
    await writeFile(join(f.options.legacyStateDirectory,'legacy-data'),'preserve');
    expect((await f.inventory()).statusCode).toBe(503);
    expect(f.download).not.toHaveBeenCalled();
  });
  it('expires the one-use review without downloading or implicitly selecting',async()=>{
    const f=await fixture();
    const clock=vi.spyOn(performance,'now').mockReturnValue(1000);
    try{
      const key=(await f.inventory()).json().data[0].key;
      const token=(await f.preview(key)).json().data.reviewToken;
      clock.mockReturnValue(301001);
      expect((await f.commit(key,token)).statusCode).toBe(409);
      expect(f.download).not.toHaveBeenCalled();
      expect(f.manager.hasActiveBudget).toBe(false);
    }finally{clock.mockRestore()}
  });
  it('serializes competing confirmations while the isolated download is in progress',async()=>{
    const f=await fixture();
    const key=(await f.inventory()).json().data[0].key;
    const token=(await f.preview(key)).json().data.reviewToken;
    const competing=(await f.preview(key)).json().data.reviewToken;
    let release!:()=>void,entered!:()=>void;
    const hold=new Promise<void>(resolve=>{release=resolve});
    const started=new Promise<void>(resolve=>{entered=resolve});
    const original=f.download.getMockImplementation()!;
    f.download.mockImplementationOnce(async(identity,dir)=>{entered();await hold;return original(identity,dir)});
    const first=f.commit(key,token);
    await started;
    try{expect((await f.commit(key,competing)).statusCode).toBe(503);expect(f.download).toHaveBeenCalledTimes(1)}
    finally{release()}
    expect((await first).statusCode).toBe(201);
    expect(f.download).toHaveBeenCalledTimes(2);
    expect((await f.commit(key,competing)).statusCode).toBe(409);
  });
  it.each(['wrong-file','wrong-group','wrong-local-id','extra-cache','hidden-cache','missing-partition','corrupt-marker'] as const)('does not open a different or unverified persisted budget after %s',async(failure)=>{
    const f=await fixture();
    const key=(await f.inventory()).json().data[0].key;
    const token=(await f.preview(key)).json().data.reviewToken;
    expect((await f.commit(key,token)).statusCode).toBe(201);
    const partition=f.manager.getStateDirectory();
    await f.manager.close();
    if(failure==='wrong-file')f.overrideLocal([b]);
    if(failure==='wrong-group')f.overrideLocal([{...a,syncId:b.syncId}]);
    if(failure==='wrong-local-id')f.overrideLocalId('99999999-9999-4999-8999-999999999999');
    if(failure==='extra-cache')f.overrideLocal([a,b]);
    if(failure==='hidden-cache')await writeFile(join(f.options.cacheDirectory,'ignored-stage'),'preserve');
    if(failure==='missing-partition')await rm(join(partition,'.personal-budget-context.json'));
    if(failure==='corrupt-marker')await writeFile(join(f.options.stateDirectory,'.first-budget-creation.json'),'{}');
    const restarted=new BudgetContextManager(f.options);
    try{
      await restarted.initialize();
      if(failure==='corrupt-marker')expect(await restarted.refreshBudgets()).toEqual([]);
      else await expect(restarted.refreshBudgets()).rejects.toBeDefined();
      await expect(restarted.switchBudget(key)).rejects.toBeDefined();
      expect(restarted.hasActiveBudget).toBe(false);
      expect(f.download).toHaveBeenCalledTimes(2);
    }finally{await restarted.close()}
  });
  it('refuses explicit reopen when the native currency no longer matches the completed attachment',async()=>{
    const f=await fixture();
    const key=(await f.inventory()).json().data[0].key;
    const token=(await f.preview(key)).json().data.reviewToken;
    expect((await f.commit(key,token)).statusCode).toBe(201);
    await f.manager.close();
    f.overrideCurrency('reopen','USD');
    const restarted=new BudgetContextManager(f.options);
    try {
      await restarted.initialize();
      expect(await restarted.refreshBudgets()).toEqual([{key,name:a.name,active:false}]);
      await expect(restarted.switchBudget(key)).rejects.toBeDefined();
      expect(restarted.hasActiveBudget).toBe(false);
      expect(f.download).toHaveBeenCalledTimes(2);
    } finally {await restarted.close()}
  });
  it.each(['stage','canonical','reopen'] as const)('rejects different observed currency during %s attachment',async(phase)=>{
    const f=await fixture();
    f.overrideCurrency(phase,'USD');
    const key=(await f.inventory()).json().data[0].key;
    const token=(await f.preview(key)).json().data.reviewToken;
    expect((await f.commit(key,token)).statusCode).toBe(502);
    expect(f.manager.hasActiveBudget).toBe(false);
    expect(JSON.parse(await readFile(join(f.options.stateDirectory,'.first-budget-creation.json'),'utf8')).status).toBe('pending');
  });
  it.each(['stage','canonical','readback','close'] as const)('fails closed across restart after %s uncertainty, without a repeated download',async phase=>{
    const f=await fixture();
    const key=(await f.inventory()).json().data[0].key;
    const token=(await f.preview(key)).json().data.reviewToken;
    f.fail(phase);
    expect((await f.commit(key,token)).statusCode).toBe(502);
    expect(f.manager.hasActiveBudget).toBe(false);
    expect(JSON.parse(await readFile(join(f.options.stateDirectory,'.first-budget-creation.json'),'utf8'))).toMatchObject({version:2,kind:'existing-budget',status:'pending'});
    expect((await f.app.inject({method:'GET',url:'/api/v1/budgets'})).json()).toEqual({data:[],movementContext:null,creationPending:true});
    const count=f.download.mock.calls.length;
    expect((await f.commit(key,token)).statusCode).toBe(409);
    await f.manager.close();
    const before=[...f.events];
    const restarted=new BudgetContextManager({...f.options,initialBudgetId:a.syncId});
    try{
      await restarted.initialize();expect(await restarted.refreshBudgets()).toEqual([]);
      expect(restarted.hasActiveBudget).toBe(false);expect(restarted.repository.isConfigured).toBe(false);
      expect(f.events).toEqual(before);expect(f.download).toHaveBeenCalledTimes(count);
    }finally{await restarted.close()}
  });
});
