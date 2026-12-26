import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ActualBudgetAdapter } from '@personal-budget/actual-adapter';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { BudgetContextManager } from '../src/budget-context.js';
import { readBackupInventory } from '../src/backup-inventory.js';
import { readBackupCreationFilesystem } from '../src/backup-creation-filesystem.js';
import type { BackupCreationReservation, BackupCreationAuthority } from '../src/backup-creation.js';
import { accounts,categories,config } from './app-test-fixtures.js';
const budgets=[{cloudFileId:'synthetic-a',syncId:'synthetic-sync-a',name:'Synthetic A'},{cloudFileId:'synthetic-b',syncId:'synthetic-sync-b',name:'Synthetic B'}];
const preview='/api/v1/backups/create/preview',commit='/api/v1/backups/create/commit',status='/api/v1/backups/status';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
function signal(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return{promise,resolve};}
async function fixture(enabled=true,held=false){
  const root=await mkdtemp(join(tmpdir(),'pb-backup-creation-routes-'));
  const hardened=join(root,'.local','hardened'),backups=join(hardened,'backups'),actual=join(hardened,'actual-server-data'),appState=join(hardened,'app-state'),legacy=join(hardened,'actual-api');
  await mkdir(backups,{recursive:true,mode:0o700});
  for(const path of [actual,appState,legacy])await mkdir(path,{mode:0o700});
  await writeFile(join(actual,'fixture'),'synthetic',{mode:0o600});
  const manager=new BudgetContextManager({serverURL:config.actualServerURL,cacheDirectory:legacy,stateDirectory:appState,legacyStateDirectory:legacy,
    createAdapter:id=>({isConfigured:!!id,listLocalBudgets:async()=>budgets,getSetupInfo:async()=>({activeBudgetName:budgets.find(item=>item.syncId===id)?.name??null,budgetNameAvailable:!!id}),
      listAccounts:async()=>accounts,listCategories:async()=>categories,listTransactions:async()=>[],close:async()=>undefined}) as unknown as ActualBudgetAdapter});
  const reservations:BackupCreationReservation[]=[];let contextReader:(()=>string|null)|undefined;
  const ownerBootId=randomUUID(),apiBootId=randomUUID();
  let authority:BackupCreationAuthority={available:true,reason:'ready',runtimeFingerprint:'a'.repeat(64),maintenanceFingerprint:'b'.repeat(64)};
  let filesystemReads=0;let beforeFilesystem:(()=>Promise<void>)|undefined;
  const entered=signal(),release=signal(),responseClosed=signal();
  let globalResponseSettled=false;
  const runtime={ownerBootId,apiBootId,readAuthority:async()=>authority,
    readFilesystem:async()=>{filesystemReads++;await beforeFilesystem?.();return readBackupCreationFilesystem(root);},
    afterResponse:(reservation:BackupCreationReservation)=>{expect(globalResponseSettled).toBe(true);reservations.push(reservation);}};
  const app=await buildApp({repository:manager.repository,budgetContext:manager,backupInventory:()=>readBackupInventory(root),
    config:{...config,get actualDataDir(){return manager.getStateDirectory();}},logger:false,
    ...(enabled?{trustedRuntime:{installOuterAdmission:app=>{
      app.addHook('onResponse',async(request)=>{if(request.url===commit)globalResponseSettled=true;});
      if(held)app.addHook('onSend',async(request,reply,payload)=>{
        if(request.url===commit&&reply.statusCode===202){reply.raw.once('close',responseClosed.resolve);entered.resolve();await release.promise;}
        return payload;
      });
    },onMovementContext:read=>{contextReader=read;},backupCreation:runtime}}:{})});
  const base=await app.listen({host:'127.0.0.1',port:0});
  const api=async(path:string,payload?:unknown)=>{
    const res=await fetch(base+path,payload===undefined?undefined:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
    return {status:res.status,json:await res.json(),headers:res.headers};
  };
  const discover=async()=> (await api('/api/v1/budgets')).json as {data:{key:string}[];movementContext:string};
  const inventory=await discover();const a=inventory.data[0]!.key,b=inventory.data[1]!.key;
  const choose=async(key:string)=>{expect((await api('/api/v1/budgets/active',{key})).status).toBe(200);return(await discover()).movementContext;};
  const first=await choose(a);
  return{root,hardened,backups,base,entered,release,responseClosed,changeBoot:(kind:'owner'|'api')=>{if(kind==='owner')runtime.ownerBootId=randomUUID();else runtime.apiBootId=randomUUID();},key:join(hardened,'backup-key.bin'),app,manager,api,discover,choose,a,b,first,ownerBootId,apiBootId,reservations,
    readContext:()=>contextReader?.(),reads:()=>filesystemReads,beforeFilesystem:(callback:()=>Promise<void>)=>{beforeFilesystem=callback;},changeAuthority:(next:BackupCreationAuthority)=>{authority=next;},
    stop:async()=>{release.resolve();try{await app.close();await manager.close();}finally{await rm(root,{recursive:true,force:true});}}};
}
describe.skipIf(process.platform!=='linux')('trusted dormant backup creation preview and reservation HTTP contract',()=>{
  it('ordinary runtime retains old inventory and cannot access creation',async()=>{
    const f=await fixture(false);try{
      const inv=await f.api(status);expect(inv.json.data.operation).toBe('not_available_from_web');expect(inv.json.data).not.toHaveProperty('creation');
      expect((await f.api(preview,{expectedMovementContext:f.first})).status).toBe(404);
    }finally{await f.stop();}
  });
  it('explicit preview and one-use commit on actual HTTP queue private exact reservation after response only',async()=>{
    const f=await fixture();try{
      expect(f.readContext()).toBe(f.first);
      const inv=await f.api(status);expect(inv.json.data).toMatchObject({operation:'create_available',creation:{available:true,reason:'ready'},key:'missing'});
      const p=await f.api(preview,{expectedMovementContext:f.first});expect(p.status).toBe(200);expect(p.headers.get('cache-control')).toBe('no-store');
      const data=p.json.data;
      expect(data).toEqual({operationId:expect.stringMatching(uuid),reviewToken:expect.stringMatching(uuid),expiresInSeconds:120,scope:'all_actual_and_personal_budget',key:'will_create',downtime:'local_api_and_actual'});
      expect(data.operationId).not.toBe(data.reviewToken);expect(f.reservations).toHaveLength(0);await expect(readFile(f.key)).rejects.toMatchObject({code:'ENOENT'});
      const body={expectedMovementContext:f.first,reviewToken:data.reviewToken,confirmed:true};
      const responses=await Promise.all([f.api(commit,body),f.api(commit,body)]);
      expect(responses.map(r=>r.status).sort()).toEqual([202,409]);
      expect(responses.find(r=>r.status===202)?.json).toEqual({data:{operationId:data.operationId,request:'submitted'}});
      await vi.waitFor(()=>expect(f.reservations).toHaveLength(1));
      expect(f.reservations[0]).toMatchObject({operationId:data.operationId,ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,contextKey:f.a,expectedMovementContext:f.first,key:'will_create',keyExpectation:{kind:'absent',empty:true}});
      expect(JSON.stringify(f.reservations)).not.toContain(f.root);
      expect((await f.api(status)).json.data.creation.available).toBe(false);await expect(readFile(f.key)).rejects.toMatchObject({code:'ENOENT'});
    }finally{await f.stop();}
  });
  it('does not advertise a first key if the structural key state changes after inventory',async()=>{
    const f=await fixture();try{
      f.beforeFilesystem(async()=>{await writeFile(f.key,Buffer.alloc(32),{mode:0o600});});
      const inv=await f.api(status);
      expect(inv.json.data).toMatchObject({key:'missing',operation:'not_available_from_web',creation:{available:false,reason:'key_unavailable'}});
      expect(f.reservations).toEqual([]);
    }finally{await f.stop();}
  });
  it('rejects stale activation ABA independently before filesystem reads',async()=>{
    const f=await fixture();try{
      const old=(await f.api(preview,{expectedMovementContext:f.first})).json.data;
      await f.choose(f.b);const next=await f.choose(f.a);expect(next).not.toBe(f.first);
      const before=f.reads();
      expect((await f.api(preview,{expectedMovementContext:f.first})).status).toBe(409);
      expect((await f.api(commit,{expectedMovementContext:f.first,reviewToken:old.reviewToken,confirmed:true})).status).toBe(409);
      expect(f.reads()).toBe(before);expect(f.reservations).toEqual([]);
      expect((await f.api(preview,{expectedMovementContext:next})).status).toBe(200);
    }finally{await f.stop();}
  });
  it.each(['key','runtime','maintenance','expiry'] as const)('rejects %s drift and consumes the stale review',async kind=>{
    const f=await fixture();try{
      if(kind==='expiry')vi.useFakeTimers({toFake:['performance']});
      const p=(await f.api(preview,{expectedMovementContext:f.first})).json.data;
      if(kind==='key')await writeFile(f.key,Buffer.alloc(32),{mode:0o600});
      if(kind==='runtime')f.changeAuthority({available:true,reason:'ready',runtimeFingerprint:'c'.repeat(64),maintenanceFingerprint:'b'.repeat(64)});
      if(kind==='maintenance')f.changeAuthority({available:true,reason:'ready',runtimeFingerprint:'a'.repeat(64),maintenanceFingerprint:'c'.repeat(64)});
      if(kind==='expiry')vi.advanceTimersByTime(120001);
      const body={expectedMovementContext:f.first,reviewToken:p.reviewToken,confirmed:true};
      expect((await f.api(commit,body)).status).toBe(409);
      expect((await f.api(commit,body)).status).toBe(409);
      expect(f.reservations).toEqual([]);
    }finally{vi.useRealTimers();await f.stop();}
  });
  it.each(['owner','api'] as const)('rejects %s boot change even with identical runtime evidence and context',async kind=>{
    const f=await fixture();try{
      const p=(await f.api(preview,{expectedMovementContext:f.first})).json.data;
      f.changeBoot(kind);
      const response=await f.api(commit,{expectedMovementContext:f.first,reviewToken:p.reviewToken,confirmed:true});
      expect(response.status).toBe(503);expect(f.reservations).toEqual([]);
    }finally{await f.stop();}
  });
  it('distinct reviewed tokens cannot race into two reservations',async()=>{
    const f=await fixture();try{
      const previews=await Promise.all([f.api(preview,{expectedMovementContext:f.first}),f.api(preview,{expectedMovementContext:f.first})]);
      expect(previews.map(p=>p.status)).toEqual([200,200]);
      const results=await Promise.all(previews.map(p=>f.api(commit,{expectedMovementContext:f.first,reviewToken:p.json.data.reviewToken,confirmed:true})));
      expect(results.map(r=>r.status).sort()).toEqual([202,409]);
      await vi.waitFor(()=>expect(f.reservations).toHaveLength(1));
      expect(f.reservations[0]!.operationId).toBe(results.find(r=>r.status===202)?.json.data.operationId);
    }finally{await f.stop();}
  });
  it('does not deliver until the actual held HTTP response completes and global hook settles',async()=>{
    const f=await fixture(true,true);try{
      const p=(await f.api(preview,{expectedMovementContext:f.first})).json.data;
      const response=f.api(commit,{expectedMovementContext:f.first,reviewToken:p.reviewToken,confirmed:true});
      await f.entered.promise;expect(f.reservations).toEqual([]);
      f.release.resolve();expect((await response).status).toBe(202);
      await vi.waitFor(()=>expect(f.reservations).toHaveLength(1));
    }finally{await f.stop();}
  });
  it('lost held response sends no trusted delivery, does not auto retry, and keeps uncertain reservation blocked',async()=>{
    const f=await fixture(true,true);try{
      const p=(await f.api(preview,{expectedMovementContext:f.first})).json.data;
      const controller=new AbortController();
      const request=fetch(f.base+commit,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({expectedMovementContext:f.first,reviewToken:p.reviewToken,confirmed:true}),signal:controller.signal});
      const rejected=expect(request).rejects.toThrow();
      await f.entered.promise;expect(f.reservations).toEqual([]);
      controller.abort();await rejected;await f.responseClosed.promise;
      f.release.resolve();
      expect((await f.api(status)).json.data.creation.available).toBe(false);
      expect((await f.api(commit,{expectedMovementContext:f.first,reviewToken:p.reviewToken,confirmed:true})).status).toBe(409);
      expect(f.reservations).toEqual([]);
    }finally{await f.stop();}
  });
  it('rejects extra fields and nonready authority without creating or committing anything',async()=>{
    const f=await fixture();try{
      expect((await f.api(preview,{expectedMovementContext:f.first,path:'/tmp/not-allowed'})).status).toBe(400);
      expect((await f.api(preview+'?extra=1',{expectedMovementContext:f.first})).status).toBe(400);
      f.changeAuthority({available:false,reason:'owner_unverified'});
      expect((await f.api(status)).json.data.creation).toEqual({available:false,reason:'owner_unverified'});
      expect((await f.api(preview,{expectedMovementContext:f.first})).status).toBe(503);
      expect(f.reservations).toEqual([]);
    }finally{await f.stop();}
  });
});
