import { mkdtemp, mkdir, lstat, rm, writeFile } from 'node:fs/promises';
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
import { parseBackupRestorationReservation, type BackupRestorationReservation } from '../src/backup-restoration.js';
import { accounts,categories,config } from './app-test-fixtures.js';
const budgets=[{cloudFileId:'synthetic-a',syncId:'synthetic-sync-a',name:'Synthetic A'},{cloudFileId:'synthetic-b',syncId:'synthetic-sync-b',name:'Synthetic B'}];
const preview='/api/v1/backups/restore/preview',commit='/api/v1/backups/restore/commit',status='/api/v1/backups/status';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
function signal(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return{promise,resolve};}
async function fixture(enabled=true,held=false){
  const root=await mkdtemp(join(tmpdir(),'pb-backup-creation-routes-'));
  const hardened=join(root,'.local','hardened'),backups=join(hardened,'backups'),actual=join(hardened,'actual-server-data'),appState=join(hardened,'app-state'),legacy=join(hardened,'actual-api');
  await mkdir(backups,{recursive:true,mode:0o700});
  for(const path of [actual,appState,legacy])await mkdir(path,{mode:0o700});
  await writeFile(join(actual,'fixture'),'synthetic',{mode:0o600});
  const label='personal-budget-20261226T120000Z-'+randomUUID()+'.tar.gz.enc';
  await writeFile(join(backups,label),'synthetic encrypted fixture',{mode:0o600});
  await writeFile(join(backups,label+'.sha256'),'synthetic checksum fixture',{mode:0o600});
  await writeFile(join(hardened,'backup-key.bin'),Buffer.alloc(32),{mode:0o600});
  async function identity(path:string){
    const x=await lstat(path,{bigint:true});return {dev:String(x.dev),ino:String(x.ino),uid:String(x.uid),gid:String(x.gid),mode:String(x.mode),nlink:String(x.nlink),size:String(x.size),mtimeNs:String(x.mtimeNs),ctimeNs:String(x.ctimeNs)};
  }
  const restorations:unknown[]=[];
  let verified=true,verifiedReads=0,holdCandidates=false;const candidateEntered=signal(),candidateRelease=signal();
  let digest='a'.repeat(64),image='sha256:'+'1'.repeat(64),platform='linux/amd64';
  const syntheticBackupRestoration={
    imageId:'sha256:'+'1'.repeat(64),platform:'linux/amd64' as const,
    readCandidates:async(labels:readonly string[])=>{if(holdCandidates){candidateEntered.resolve();await candidateRelease.promise;}return labels.includes(label)?[{label,archive:await identity(join(backups,label)),sidecar:await identity(join(backups,label+'.sha256'))}]:[];},
    verifySource:async(source:unknown)=>{verifiedReads++;if(!verified)throw Error('synthetic untrusted payload /secret/path');return {source,createdAt:'2026-12-26T12:00:00.000Z',sizeBytes:Buffer.byteLength('synthetic encrypted fixture'),schemaVersion:4,verification:'authenticated_same_approved_runtime',ciphertextDigest:digest,manifestDigest:'b'.repeat(64),imageId:image,platform};},
    afterResponse:(reservation:unknown)=>{expect(globalResponseSettled).toBe(true);restorations.push(reservation);}
  };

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
      app.addHook('onResponse',async(request)=>{if(request.url===commit||request.url==='/api/v1/backups/create/commit')globalResponseSettled=true;});
      if(held)app.addHook('onSend',async(request,reply,payload)=>{
        if(request.url===commit&&reply.statusCode===202){reply.raw.once('close',responseClosed.resolve);entered.resolve();await release.promise;}
        return payload;
      });
    },onMovementContext:read=>{contextReader=read;},backupCreation:runtime,syntheticBackupRestoration}}:{})});
  const base=await app.listen({host:'127.0.0.1',port:0});
  const api=async(path:string,payload?:unknown)=>{
    const res=await fetch(base+path,payload===undefined?undefined:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
    return {status:res.status,json:await res.json(),headers:res.headers};
  };
  const discover=async()=> (await api('/api/v1/budgets')).json as {data:{key:string}[];movementContext:string};
  const inventory=await discover();const a=inventory.data[0]!.key,b=inventory.data[1]!.key;
  const choose=async(key:string)=>{expect((await api('/api/v1/budgets/active',{key})).status).toBe(200);return(await discover()).movementContext;};
  const first=await choose(a);
  return{root,hardened,backups,base,label,restorations,candidateEntered,candidateRelease,holdCandidates:()=>{holdCandidates=true;},verifyFalse:()=>{verified=false;},changeDigest:()=>{digest='c'.repeat(64);},wrongImage:()=>{image='sha256:'+'2'.repeat(64);},wrongPlatform:()=>{platform='linux/arm64';},verifiedReads:()=>verifiedReads,entered,release,responseClosed,changeBoot:(kind:'owner'|'api')=>{if(kind==='owner')runtime.ownerBootId=randomUUID();else runtime.apiBootId=randomUUID();},key:join(hardened,'backup-key.bin'),app,manager,api,discover,choose,a,b,first,ownerBootId,apiBootId,reservations,
    readContext:()=>contextReader?.(),reads:()=>filesystemReads,beforeFilesystem:(callback:()=>Promise<void>)=>{beforeFilesystem=callback;},changeAuthority:(next:BackupCreationAuthority)=>{authority=next;},
    stop:async()=>{release.resolve();candidateRelease.resolve();try{await app.close();await manager.close();}finally{await rm(root,{recursive:true,force:true});}}};
}

describe.skipIf(process.platform!=='linux')('dormant full restoration HTTP contract',()=>{
  async function selection(f:Awaited<ReturnType<typeof fixture>>){
    const response=await f.api(status);expect(response.status).toBe(200);
    expect(response.json.data.restoration).toEqual({available:true,reason:'ready',selections:[{label:f.label,archiveSelectionId:expect.stringMatching(uuid)}]});
    return response.json.data.restoration.selections[0].archiveSelectionId as string;
  }
  async function review(f:Awaited<ReturnType<typeof fixture>>){
    const archiveSelectionId=await selection(f);
    const response=await f.api(preview,{expectedMovementContext:f.first,archiveSelectionId});
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.json.data).toEqual({operationId:expect.stringMatching(uuid),reviewToken:expect.stringMatching(uuid),
      expiresInSeconds:120,archiveSelectionId,scope:'replace_all_actual_and_personal_budget',
      source:{createdAt:'2026-12-26T12:00:00.000Z',sizeBytes:Buffer.byteLength('synthetic encrypted fixture'),schemaVersion:4,verification:'authenticated_same_approved_runtime'},
      safetyBackup:'required_verified_before_restore',downtime:'local_api_and_actual'});
    expect(new Set([archiveSelectionId,response.json.data.operationId,response.json.data.reviewToken]).size).toBe(3);
    return response.json.data;
  }
  it('ordinary runtime has no restoration capability or route',async()=>{
    const f=await fixture(false);try{
      expect((await f.api(status)).json.data).not.toHaveProperty('restoration');
      expect((await f.api(preview,{expectedMovementContext:f.first,archiveSelectionId:randomUUID()})).status).toBe(404);
    }finally{await f.stop();}
  });
  it('never registers restoration in a production runtime even with a dormant fixture supplied',async()=>{
    const old=process.env.NODE_ENV;process.env.NODE_ENV='production';
    try{
      const f=await fixture();try{
        const result=await f.api(status);
        expect(result.json.data.creation).toEqual({available:true,reason:'ready'});
        expect(result.json.data).not.toHaveProperty('restoration');
        expect((await f.api(preview,{expectedMovementContext:f.first,archiveSelectionId:randomUUID()})).status).toBe(404);
        expect((await f.api(commit,{expectedMovementContext:f.first,reviewToken:randomUUID(),confirmed:true})).status).toBe(404);
        expect(f.restorations).toEqual([]);expect(f.reservations).toEqual([]);
      }finally{await f.stop();}
    }finally{if(old===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=old;}
  });
  it('opaque inventory does not authenticate payload; preview and commit reauthenticate exact source and queue once',async()=>{
    const f=await fixture();try{
      const data=await review(f);expect(f.verifiedReads()).toBe(1);
      expect(f.restorations).toEqual([]);
      const body={expectedMovementContext:f.first,reviewToken:data.reviewToken,confirmed:true};
      const responses=await Promise.all([f.api(commit,body),f.api(commit,body)]);
      expect(responses.map(r=>r.status).sort()).toEqual([202,409]);
      await vi.waitFor(()=>expect(f.restorations).toHaveLength(1));
      expect(f.verifiedReads()).toBe(2);
      expect(f.restorations[0]).toMatchObject({kind:'restore-full',operationId:data.operationId,ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,contextKey:f.a,expectedMovementContext:f.first,safetyBackup:'required_verified_before_restore'});
      expect(JSON.stringify(f.restorations)).not.toContain(f.root);
      expect((await f.api(status)).json.data.restoration.available).toBe(false);
      expect(f.reservations).toEqual([]);
    }finally{await f.stop();}
  });
  it('parses only an exact restore-specific reservation from the settled consent response',async()=>{
    const f=await fixture();try{
      const data=await review(f);
      expect((await f.api(commit,{expectedMovementContext:f.first,reviewToken:data.reviewToken,confirmed:true})).status).toBe(202);
      await vi.waitFor(()=>expect(f.restorations).toHaveLength(1));
      const original=f.restorations[0] as BackupRestorationReservation;
      const parsed=parseBackupRestorationReservation(original);
      expect(parsed).toEqual(original);expect(Object.isFrozen(parsed.source.source.archive)).toBe(true);
      const invalid=[
        {...original,path:f.root},
        {...original,kind:'create'},
        {...original,ownerBootId:original.apiBootId},
        {...original,expectedMovementContext:original.contextKey},
        {...original,keyExpectation:{kind:'absent',empty:true,backupDirectory:original.directories.backups}},
        {...original,source:{...original.source,source:{...original.source.source,label:'../'+f.label}}},
        {...original,source:{...original.source,source:{...original.source.source,sidecar:original.source.source.archive}}},
        {...original,source:{...original.source,source:{...original.source.source,archive:{...original.source.source.archive,uid:'999999'}}}},
        {...original,source:{...original.source,source:{...original.source.source,archive:{...original.source.source.archive,mode:String(0o100644)}}}},
        {...original,source:{...original.source,source:{...original.source.source,archive:{...original.source.source.archive,size:'1'}}}},
        {...original,safetyBackup:'optional'},
        Object.defineProperty({...original},'source',{get(){throw Error('must not execute accessor');},enumerable:true}),
      ];
      for(const value of invalid)expect(()=>parseBackupRestorationReservation(value)).toThrow('Invalid trusted restore reservation.');
      expect(f.reservations).toEqual([]);
    }finally{await f.stop();}
  });
  it('creation and restoration cannot race into separate reservations',async()=>{
    const f=await fixture();try{
      const restored=await review(f);const create=(await f.api('/api/v1/backups/create/preview',{expectedMovementContext:f.first})).json.data;
      const out=await Promise.all([f.api(commit,{expectedMovementContext:f.first,reviewToken:restored.reviewToken,confirmed:true}),
        f.api('/api/v1/backups/create/commit',{expectedMovementContext:f.first,reviewToken:create.reviewToken,confirmed:true})]);
      expect(out.map(r=>r.status).sort()).toEqual([202,409]);
      await vi.waitFor(()=>expect(f.reservations.length+f.restorations.length).toBe(1));
    }finally{await f.stop();}
  });
  it('does not advertise a new operation if a reservation wins during inventory reads',async()=>{
    const f=await fixture();try{
      const data=(await f.api('/api/v1/backups/create/preview',{expectedMovementContext:f.first})).json.data;
      f.holdCandidates();const pending=f.api(status);
      await f.candidateEntered.promise;
      expect((await f.api('/api/v1/backups/create/commit',{expectedMovementContext:f.first,reviewToken:data.reviewToken,confirmed:true})).status).toBe(202);
      f.candidateRelease.resolve();const inv=await pending;
      expect(inv.json.data.creation).toEqual({available:false,reason:'maintenance_pending'});
      expect(inv.json.data.restoration).toEqual({available:false,reason:'maintenance_pending',selections:[]});
      expect(inv.json.data.operation).toBe('not_available_from_web');
    }finally{await f.stop();}
  });
  it('rejects stale activation ABA before source authentication',async()=>{
    const f=await fixture();try{
      const selectionId=await selection(f);
      expect(f.verifiedReads()).toBe(0);
      await f.choose(f.b);await f.choose(f.a);
      expect((await f.api(preview,{expectedMovementContext:f.first,archiveSelectionId:selectionId})).status).toBe(409);
      expect(f.verifiedReads()).toBe(0);
    }finally{await f.stop();}
  });
  it('rejects failed source verification without exposing private error or dispatch',async()=>{
    const f=await fixture();try{
      const archiveSelectionId=await selection(f);f.verifyFalse();
      const p=await f.api(preview,{expectedMovementContext:f.first,archiveSelectionId});
      expect(p.status).toBe(422);expect(p.json.error.code).toBe('RESTORE_SOURCE_NOT_VERIFIED');expect(JSON.stringify(p.json)).not.toContain('/secret/path');
      expect(f.restorations).toEqual([]);
    }finally{await f.stop();}
  });
  it.each(['image','platform'] as const)('rejects authenticated evidence for another %s',async kind=>{
    const f=await fixture();try{
      const archiveSelectionId=await selection(f);
      if(kind==='image')f.wrongImage();else f.wrongPlatform();
      expect((await f.api(preview,{expectedMovementContext:f.first,archiveSelectionId})).status).toBe(422);
      expect(f.restorations).toEqual([]);
    }finally{await f.stop();}
  });
  it.each(['digest','sidecar','key','expiry','owner','api'] as const)('rejects %s drift at commit without dispatch',async kind=>{
    const f=await fixture();try{
      if(kind==='expiry')vi.useFakeTimers({toFake:['performance']});
      const data=await review(f);
      if(kind==='digest')f.changeDigest();
      if(kind==='sidecar')await writeFile(join(f.backups,f.label+'.sha256'),'changed',{mode:0o600});
      if(kind==='key')await writeFile(f.key,Buffer.alloc(32,1),{mode:0o600});
      if(kind==='expiry')vi.advanceTimersByTime(120001);
      if(kind==='owner'||kind==='api')f.changeBoot(kind);
      const body={expectedMovementContext:f.first,reviewToken:data.reviewToken,confirmed:true};
      expect([409,422,503]).toContain((await f.api(commit,body)).status);
      expect((await f.api(commit,body)).status).toBe(409);expect(f.restorations).toEqual([]);
    }finally{vi.useRealTimers();await f.stop();}
  });
  it('rejects source selection expired before authentication',async()=>{
    const f=await fixture();try{
      vi.useFakeTimers({toFake:['performance']});
      const archiveSelectionId=await selection(f);
      vi.advanceTimersByTime(300001);
      expect((await f.api(preview,{expectedMovementContext:f.first,archiveSelectionId})).status).toBe(409);
      expect(f.verifiedReads()).toBe(0);
    }finally{vi.useRealTimers();await f.stop();}
  });
  it('does not deliver if the boot changes after reservation and before response completion',async()=>{
    const f=await fixture(true,true);try{
      const data=await review(f);
      const response=f.api(commit,{expectedMovementContext:f.first,reviewToken:data.reviewToken,confirmed:true});
      await f.entered.promise;expect(f.restorations).toEqual([]);
      f.changeBoot('owner');f.release.resolve();expect((await response).status).toBe(202);
      await f.api(status);
      expect(f.restorations).toEqual([]);
    }finally{await f.stop();}
  });
  it('lost held response sends no restoration and blocks both operation kinds',async()=>{
    const f=await fixture(true,true);try{
      const data=await review(f);
      const controller=new AbortController();
      const request=fetch(f.base+commit,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({expectedMovementContext:f.first,reviewToken:data.reviewToken,confirmed:true}),signal:controller.signal});
      const rejected=expect(request).rejects.toThrow();
      await f.entered.promise;expect(f.restorations).toEqual([]);
      controller.abort();await rejected;await f.responseClosed.promise;
      f.release.resolve();const inv=await f.api(status);
      expect(inv.json.data.restoration.available).toBe(false);expect(inv.json.data.creation.available).toBe(false);
      expect((await f.api('/api/v1/backups/create/preview',{expectedMovementContext:f.first})).status).toBe(409);
      expect(f.restorations).toEqual([]);expect(f.reservations).toEqual([]);
    }finally{await f.stop();}
  });
  it('does not offer an eligible UUID for missing sidecar or key',async()=>{
    const f=await fixture();try{
      await rm(join(f.backups,f.label+'.sha256'));
      let inv=await f.api(status);
      expect(inv.json.data.restoration).toEqual({available:false,reason:'no_eligible_archive',selections:[]});
      await rm(f.key);
      inv=await f.api(status);
      expect(inv.json.data.restoration.available).toBe(false);
      expect(f.verifiedReads()).toBe(0);
    }finally{await f.stop();}
  });
  it('requires explicit true and no raw archive selection or path on commit',async()=>{
    const f=await fixture();try{
      const p=await review(f);
      const body={expectedMovementContext:f.first,reviewToken:p.reviewToken,confirmed:true};
      expect((await f.api(commit,{...body,confirmed:false})).status).toBe(400);
      expect((await f.api(commit,{...body,archiveSelectionId:p.archiveSelectionId})).status).toBe(400);
      expect((await f.api(preview,{expectedMovementContext:f.first,archiveSelectionId:p.archiveSelectionId,path:'/tmp/notAllowed'})).status).toBe(400);
      expect(f.restorations).toEqual([]);
    }finally{await f.stop();}
  });
});
