import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { attachOwnedRestoreParentIpc, consumeOwnedRestoreReviewRequest, consumeOwnedRestoreReservationDelivery } from '../../../scripts/maintenance-restore-ipc.js';
import { parseBackupRestorationReservation, type BackupRestorationReservation } from '../src/backup-restoration.js';

function fixture(){
  const ownerBootId=randomUUID(),apiBootId=randomUUID(),operationId=randomUUID(),archiveSelectionId=randomUUID();
  const contextKey='a'.repeat(64),expectedMovementContext='b'.repeat(64);
  const review={kind:'restore-full',operationId,archiveSelectionId,contextKey,expectedMovementContext};
  const directory={dev:'1',ino:'7',uid:'1000',gid:'1000',mode:String(0o40700)};
  const file=(ino:string,size:string)=>({...directory,ino,size,mode:String(0o100600),nlink:'1',mtimeNs:'1',ctimeNs:'1'});
  const directories=Object.fromEntries(['root','local','hardened','backups','actual','appState','legacy'].map((name,index)=>[name,{...directory,ino:String(10+index)}]));
  const reservation=parseBackupRestorationReservation({kind:'restore-full',operationId,ownerBootId,apiBootId,contextKey,expectedMovementContext,
    runtimeFingerprint:'c'.repeat(64),maintenanceFingerprint:'d'.repeat(64),keyExpectation:{kind:'existing',identity:file('20','32')},directories,
    source:{source:{label:'personal-budget-20261226T120000Z-'+randomUUID()+'.tar.gz.enc',archive:file('21','64'),sidecar:file('22','112')},
      createdAt:'2026-12-26T12:00:00.000Z',sizeBytes:64,schemaVersion:4,verification:'authenticated_same_approved_runtime',
      ciphertextDigest:'e'.repeat(64),manifestDigest:'f'.repeat(64),imageId:'sha256:'+'1'.repeat(64),platform:'linux/amd64'},
    safetyBackup:'required_verified_before_restore'});
  return {ownerBootId,apiBootId,review,reservation};
}
function waitMessage(child:ChildProcess,kind:string):Promise<Record<string,unknown>>{
  return new Promise((resolve,reject)=>{
    const done=()=>{child.off('message',onMessage);child.off('exit',onExit);};
    const onMessage=(message:unknown)=>{if(!message||typeof message!=='object'||!('kind' in message)||message.kind!==kind)return;done();resolve(message as Record<string,unknown>);};
    const onExit=()=>{done();reject(Error('test child exited'));};
    child.on('message',onMessage);child.once('exit',onExit);
  });
}
async function childFor(source:string){
  const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',source],
    {stdio:['ignore','ignore','pipe','ipc'],env:{PATH:process.env.PATH}});
  await waitMessage(child,'test-ready');
  return child;
}
async function finish(child:ChildProcess){
  if(child.exitCode!==null||child.signalCode!==null)return;
  const exited=once(child,'exit');
  if(child.connected)child.send({kind:'test-close'});
  else child.kill();
  await exited;
}
const moduleUrl=new URL('../../../scripts/maintenance-restore-ipc.ts',import.meta.url).href;
function childSource(f:ReturnType<typeof fixture>){
  return `
    import {createOwnedRestoreChildIpc} from ${JSON.stringify(moduleUrl)};
    const control=createOwnedRestoreChildIpc({ownerBootId:${JSON.stringify(f.ownerBootId)},apiBootId:${JSON.stringify(f.apiBootId)}});
    let reviewed,offset=0;
    const now=performance.now.bind(performance);performance.now=()=>now()+offset;
    process.on('message',async message=>{
      if(message.kind==='owned-api-restore-review-result'&&message.reservation===null)process.send({kind:'test-negative',value:message});
      if(message.kind==='test-review'){
        try{reviewed=await control.review(message.review??${JSON.stringify(f.review)});process.send({kind:'test-reviewed',value:reviewed});}
        catch{process.send({kind:'test-reviewed',value:null});}
      }
      if(message.kind==='test-list'){try{process.send({kind:'test-listed',value:await control.listSelections()});}catch{process.send({kind:'test-listed',value:null});}}
      if(message.kind==='test-expire'){offset+=121000;process.send({kind:'test-expired'});}
      if(message.kind==='test-advance-review-clock'){offset+=181000;process.send({kind:'test-review-clock-advanced'});}
      if(message.kind==='test-accept'){control.afterResponse(reviewed);control.afterResponse(reviewed);process.send({kind:'test-finished'});}
      if(message.kind==='test-close'){control.close();process.disconnect();}
    });
    process.send({kind:'test-ready'});
  `;
}
describe('dormant distinct restore IPC with actual child processes',()=>{
  it('keeps archive authentication review alive beyond the five-second handshake without auto-accepting it',async()=>{
    const f=fixture(),child=await childFor(childSource(f));const accepted:BackupRestorationReservation[]=[];let reads=0;
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,
      prepareReview:async(review,proof)=>{
        consumeOwnedRestoreReviewRequest(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},review,proof);
        reads++;await new Promise(resolve=>setTimeout(resolve,5_250));return f.reservation;
      },afterReservation:r=>accepted.push(r)});
    try{
      await parent.enable();const reply=waitMessage(child,'test-reviewed');child.send({kind:'test-review'});
      expect((await reply).value).toEqual(f.reservation);expect(reads).toBe(1);expect(accepted).toEqual([]);
      const done=waitMessage(child,'test-finished');child.send({kind:'test-accept'});await done;
      expect(accepted).toEqual([f.reservation]);
    }finally{parent.close();await finish(child);}
  },20_000);
  it.each(['callback rejection','malformed callback'])('delivers %s immediately without accepting or reopening the restore bridge',async scenario=>{
    const f=fixture(),child=await childFor(childSource(f));const accepted:unknown[]=[];let reads=0;
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,
      prepareReview:async(review,proof)=>{
        consumeOwnedRestoreReviewRequest(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},review,proof);
        reads++;if(scenario==='callback rejection')throw Error('private-source-failure');
        return {...f.reservation,ownerBootId:randomUUID()};
      },afterReservation:r=>accepted.push(r)});
    try{
      await parent.enable();let observed:unknown='pending';
      const reply=waitMessage(child,'test-reviewed').then(value=>{observed=value.value;},()=>undefined);
      const request=waitMessage(child,'owned-api-restore-review-request'),negative=waitMessage(child,'test-negative');
      child.send({kind:'test-review'});await vi.waitFor(()=>expect(parent.state).toBe('closed'));
      await vi.waitFor(()=>expect(observed).toBeNull(),{timeout:1000});await reply;
      expect((await negative).value).toEqual({version:1,kind:'owned-api-restore-review-result',ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,requestId:(await request).requestId,reservation:null});
      const again=waitMessage(child,'test-reviewed');child.send({kind:'test-review',review:{...f.review,operationId:randomUUID(),archiveSelectionId:randomUUID()}});
      expect((await again).value).toBeNull();
      const done=waitMessage(child,'test-finished');child.send({kind:'test-accept'});await done;
      expect(accepted).toEqual([]);expect(reads).toBe(1);
    }finally{parent.close();await finish(child);}
  },20_000);
  it.each(['expired','disconnected','already closed'])('does not send a negative reply after the exact request is %s',async scenario=>{
    const f=fixture(),child=await childFor(childSource(f));const accepted:unknown[]=[],negative:unknown[]=[];
    let release!:()=>void,started!:()=>void,finished!:()=>void;
    const entered=new Promise<void>(resolve=>{started=resolve;}),hold=new Promise<void>(resolve=>{release=resolve;}),settled=new Promise<void>(resolve=>{finished=resolve;});
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,
      prepareReview:async(review,proof)=>{consumeOwnedRestoreReviewRequest(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},review,proof);started();await hold;finished();throw Error('private-source-failure');},afterReservation:r=>accepted.push(r)});
    child.on('message',m=>{if(m&&typeof m==='object'&&'kind' in m&&m.kind==='test-negative')negative.push(m);});
    const now=performance.now.bind(performance);let offset=0;
    const clock=vi.spyOn(performance,'now').mockImplementation(()=>now()+offset);
    try{
      await parent.enable();child.send({kind:'test-review'});await entered;
      if(scenario==='expired')offset=181_000;
      else if(scenario==='already closed')parent.close();
      else {const disconnected=once(child,'disconnect');child.send({kind:'test-close'});await disconnected;}
      release();await settled;await vi.waitFor(()=>expect(parent.state).toBe('closed'));
      if(child.connected){const drained=waitMessage(child,'test-finished');child.send({kind:'test-accept'});await drained;}
      expect(negative).toEqual([]);expect(accepted).toEqual([]);
    }finally{clock.mockRestore();release();parent.close();await finish(child);}
  },20_000);
  it('discards a late review result beyond the distinct authentication deadline even before timer callbacks',async()=>{
    const f=fixture(),child=await childFor(childSource(f));const accepted:unknown[]=[];let release!:()=>void,started!:()=>void;
    const hold=new Promise<void>(resolve=>{release=resolve;}),entered=new Promise<void>(resolve=>{started=resolve;});
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,
      prepareReview:async(review,proof)=>{
        consumeOwnedRestoreReviewRequest(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},review,proof);
        started();await hold;return f.reservation;
      },afterReservation:r=>accepted.push(r)});
    try{
      await parent.enable();const reply=waitMessage(child,'test-reviewed');child.send({kind:'test-review'});await entered;
      const advanced=waitMessage(child,'test-review-clock-advanced');child.send({kind:'test-advance-review-clock'});await advanced;
      release();expect((await reply).value).toBeNull();
      const done=waitMessage(child,'test-finished');child.send({kind:'test-accept'});await done;
      expect(accepted).toEqual([]);
    }finally{release();parent.close();await finish(child);}
  },20_000);
  it('fails closed at the parent monotonic authentication deadline even if verification resolves before its timer runs',async()=>{
    const f=fixture(),child=await childFor(childSource(f));const accepted:unknown[]=[];let release!:()=>void,started!:()=>void;
    const hold=new Promise<void>(resolve=>{release=resolve;}),entered=new Promise<void>(resolve=>{started=resolve;});
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,
      prepareReview:async(review,proof)=>{
        consumeOwnedRestoreReviewRequest(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},review,proof);
        started();await hold;return f.reservation;
      },afterReservation:r=>accepted.push(r)});
    const now=performance.now.bind(performance);let offset=0;
    const spy=vi.spyOn(performance,'now').mockImplementation(()=>now()+offset);
    try{
      await parent.enable();child.send({kind:'test-review'});await entered;offset=181_000;release();
      await vi.waitFor(()=>expect(parent.state).toBe('closed'));expect(accepted).toEqual([]);
    }finally{spy.mockRestore();release();parent.close();await finish(child);}
  },20_000);

  it('requires enable and exact parent review before one settled reservation delivery',async()=>{
    const f=fixture(),child=await childFor(childSource(f));const accepted:BackupRestorationReservation[]=[];let reads=0;
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,
      prepareReview:async(review,proof)=>{
        expect(review).toEqual(f.review);expect(JSON.stringify(proof)).toBe('{}');
        expect(()=>consumeOwnedRestoreReviewRequest(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},review,{...proof})).toThrow();
        consumeOwnedRestoreReviewRequest(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},review,proof);
        expect(()=>consumeOwnedRestoreReviewRequest(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},review,proof)).toThrow();
        reads++;return f.reservation;
      },
      afterReservation:(reservation,review,proof)=>{
        expect(JSON.stringify(proof)).toBe('{}');
        expect(()=>consumeOwnedRestoreReservationDelivery(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},reservation,review,{...proof})).toThrow();
        consumeOwnedRestoreReservationDelivery(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},reservation,review,proof);
        expect(()=>consumeOwnedRestoreReservationDelivery(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},reservation,review,proof)).toThrow();
        accepted.push(reservation);
      }});
    try{
      const before=waitMessage(child,'test-reviewed');child.send({kind:'test-review'});expect((await before).value).toBeNull();expect(reads).toBe(0);
      await parent.enable();
      const reply=waitMessage(child,'test-reviewed');child.send({kind:'test-review'});expect((await reply).value).toEqual(f.reservation);
      expect(reads).toBe(1);expect(accepted).toEqual([]);
      const done=waitMessage(child,'test-finished');child.send({kind:'test-accept'});await done;
      expect(accepted).toEqual([f.reservation]);expect(parent.state).toBe('accepted');
    }finally{parent.close();await finish(child);}
  },20_000);
  it.each(['wrong-nonce','source-drift','creation-kind','wrong-owner','raw-path'])('rejects %s instead of dispatching a substituted reservation',async kind=>{
    const f=fixture(),source=`
      const review=${JSON.stringify(f.review)},reservation=${JSON.stringify(f.reservation)},ownerBootId=${JSON.stringify(f.ownerBootId)},apiBootId=${JSON.stringify(f.apiBootId)};
      const requestId=${JSON.stringify(randomUUID())};
      const envelope=(kind,fields={})=>({version:1,kind,ownerBootId,apiBootId,...fields});
      process.on('message',message=>{
        if(message.kind==='owned-api-restore-enable')process.send(envelope('owned-api-restore-enabled',{requestId:message.requestId}));
        if(message.kind==='test-review')process.send(envelope('owned-api-restore-review-request',{requestId,review}));
        if(message.kind==='owned-api-restore-review-result'){
          const changed=structuredClone(reservation),scenario=${JSON.stringify(kind)};
          if(scenario==='source-drift')changed.source.ciphertextDigest='2'.repeat(64);
          if(scenario==='creation-kind')changed.kind='create';
          if(scenario==='wrong-owner')changed.ownerBootId=${JSON.stringify(randomUUID())};
          if(scenario==='raw-path')changed.path='../unsafe';
          process.send(envelope('owned-api-restore-reservation',{requestId:scenario==='wrong-nonce'?${JSON.stringify(randomUUID())}:requestId,reservation:changed}));
          process.send(envelope('owned-api-restore-reservation',{requestId,reservation}));
          process.send({kind:'test-finished'});
        }
        if(message.kind==='test-close')process.disconnect();
      });
      process.send({kind:'test-ready'});
    `;
    const child=await childFor(source);const accepted:unknown[]=[];
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,prepareReview:async()=>f.reservation,afterReservation:r=>accepted.push(r)});
    try{await parent.enable();const done=waitMessage(child,'test-finished');child.send({kind:'test-review'});await done;expect(accepted).toEqual([]);expect(parent.state).toBe('closed');}
    finally{parent.close();await finish(child);}
  },20_000);
  it('rejects a wrong response nonce in the actual child and never emits a reservation',async()=>{
    const f=fixture(),child=await childFor(childSource(f));const sent:unknown[]=[];
    const onMessage=(m:unknown)=>{if(m&&typeof m==='object'&&'kind' in m&&m.kind==='owned-api-restore-reservation')sent.push(m);};
    child.on('message',onMessage);
    try{
      const started=waitMessage(child,'owned-api-restore-enabled');
      const ids={version:1,ownerBootId:f.ownerBootId,apiBootId:f.apiBootId};
      child.send({...ids,kind:'owned-api-restore-enable',requestId:randomUUID()});await started;
      const request=waitMessage(child,'owned-api-restore-review-request'),reply=waitMessage(child,'test-reviewed');
      child.send({kind:'test-review'});await request;
      child.send({...ids,kind:'owned-api-restore-review-result',requestId:randomUUID(),reservation:f.reservation});
      expect((await reply).value).toBeNull();
      const done=waitMessage(child,'test-finished');child.send({kind:'test-accept'});await done;
      expect(sent).toEqual([]);
    }finally{child.off('message',onMessage);await finish(child);}
  },20_000);
  it('disarms an exact child on a concurrent review request; no late result or backup message can dispatch',async()=>{
    const f=fixture(),source=`
      const ids={version:1,ownerBootId:${JSON.stringify(f.ownerBootId)},apiBootId:${JSON.stringify(f.apiBootId)}};
      const review=${JSON.stringify(f.review)};
      process.on('message',m=>{
        if(m.kind==='owned-api-restore-enable')process.send({...ids,kind:'owned-api-restore-enabled',requestId:m.requestId});
        if(m.kind==='test-review'){
          process.send({...ids,kind:'owned-api-backup-reservation',reservation:${JSON.stringify(f.reservation)}});
          process.send({...ids,kind:'owned-api-restore-review-request',requestId:${JSON.stringify(randomUUID())},review});
          process.send({...ids,kind:'owned-api-restore-review-request',requestId:${JSON.stringify(randomUUID())},review});
          process.send({kind:'test-finished'});
        }
        if(m.kind==='test-close')process.disconnect();
      });process.send({kind:'test-ready'});
    `;
    const child=await childFor(source);let release!:()=>void,reads=0;const accepted:unknown[]=[];
    const hold=new Promise<void>(resolve=>{release=resolve;});
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,
      prepareReview:async()=>{reads++;await hold;return f.reservation;},afterReservation:r=>accepted.push(r)});
    try{
      await parent.enable();const done=waitMessage(child,'test-finished');child.send({kind:'test-review'});await done;
      expect(parent.state).toBe('closed');expect(reads).toBe(1);release();await new Promise(resolve=>setImmediate(resolve));
      expect(accepted).toEqual([]);
    }finally{release();parent.close();await finish(child);}
  },20_000);


  it('lists only bounded opaque selections through exact owned IPC, never a path or review authorization',async()=>{
    const f=fixture(),child=await childFor(childSource(f));let reads=0,mode='available';const accepted:unknown[]=[];
    const selection={label:f.reservation.source.source.label,archiveSelectionId:f.review.archiveSelectionId};
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,
      listSelections:async()=>{reads++;if(mode==='unavailable')throw Error('private');return mode==='malformed'?[{...selection,path:'private'}]:[selection];},
      prepareReview:async()=>f.reservation,afterReservation:r=>accepted.push(r)});
    async function list(){const result=waitMessage(child,'test-listed');child.send({kind:'test-list'});return (await result).value;}
    try{
      expect(await list()).toBeNull();expect(reads).toBe(0);
      await parent.enable();expect(await list()).toEqual([selection]);expect(reads).toBe(1);
      mode='unavailable';expect(await list()).toBeNull();expect(parent.state).toBe('enabled');
      mode='available';expect(await list()).toEqual([selection]);expect(reads).toBe(3);
      mode='malformed';expect(await list()).toBeNull();expect(parent.state).toBe('closed');expect(accepted).toEqual([]);
    }finally{parent.close();await finish(child);}
  },20_000);

  it('expires only unused reviews and permits a distinct fresh choice, never an old replay or accepted reset',async()=>{
    const f=fixture(),child=await childFor(childSource(f));const accepted:unknown[]=[];let reads=0,offset=0;
    const second={...f.review,operationId:randomUUID(),archiveSelectionId:randomUUID()};
    const now=performance.now.bind(performance);const clock=vi.spyOn(performance,'now').mockImplementation(()=>now()+offset);
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,
      prepareReview:async(review)=>{reads++;return parseBackupRestorationReservation({...f.reservation,operationId:review.operationId});},
      afterReservation:r=>accepted.push(r)});
    async function review(review?:typeof f.review){const result=waitMessage(child,'test-reviewed');child.send({kind:'test-review',review});return (await result).value;}
    async function expire(){offset+=121_000;const result=waitMessage(child,'test-expired');child.send({kind:'test-expire'});await result;}
    try{
      await parent.enable();expect(await review()).toEqual(f.reservation);
      expect(await review(second)).toBeNull();expect(reads).toBe(1);
      await expire();expect(await review()).toBeNull();expect(reads).toBe(1);
      expect(await review(second)).toMatchObject({operationId:second.operationId});expect(reads).toBe(2);
      const done=waitMessage(child,'test-finished');child.send({kind:'test-accept'});await done;
      expect(accepted).toHaveLength(1);expect(parent.state).toBe('accepted');
      await expire();expect(await review({...second,operationId:randomUUID(),archiveSelectionId:randomUUID()})).toBeNull();
      expect(accepted).toHaveLength(1);expect(reads).toBe(2);
    }finally{clock.mockRestore();parent.close();await finish(child);}
  },20_000);
});

const creationUrl=new URL('../src/backup-creation.ts',import.meta.url).href;
const restorationUrl=new URL('../src/backup-restoration.ts',import.meta.url).href;
const maintenanceRoutesUrl=new URL('../src/backup-maintenance-routes.ts',import.meta.url).href;
function ownedControllerChildSource(f:ReturnType<typeof fixture>,shortHttpTimeout=false){
  return `
    import {createOwnedRestoreChildIpc} from ${JSON.stringify(moduleUrl)};
    import {BackupCreation} from ${JSON.stringify(creationUrl)};
    import {OwnedBackupRestoration} from ${JSON.stringify(restorationUrl)};
    import {registerBackupMaintenanceRoutes} from ${JSON.stringify(maintenanceRoutesUrl)};
    import Fastify from 'fastify';
    const f=${JSON.stringify(f)},base=f.reservation,boot={ownerBootId:f.ownerBootId,apiBootId:f.apiBootId};
    const control=createOwnedRestoreChildIpc(boot);
    let movementContext=base.expectedMovementContext,runtimeFingerprint=base.runtimeFingerprint,offset=0,review,reserved,holder;
    const now=performance.now.bind(performance);performance.now=()=>now()+offset;
    const creationRuntime={...boot,readAuthority:async()=>({available:true,reason:'ready',runtimeFingerprint,maintenanceFingerprint:base.maintenanceFingerprint}),
      readFilesystem:async()=>({available:true,key:'existing',keyExpectation:base.keyExpectation,directories:base.directories,requiredBytes:'1'}),
      afterResponse:()=>{throw Error('wrong creation dispatch');}};
    const creation=new BackupCreation(creationRuntime,async()=>({key:base.contextKey,movementContext}));
    let forgedRejected=false,wrongBootRejected=false;
    try{new OwnedBackupRestoration(creation,{...control});}catch{forgedRejected=true;}
    try{new OwnedBackupRestoration(new BackupCreation({...boot,apiBootId:base.operationId},async()=>null),control);}catch{wrongBootRejected=true;}
    const restoration=new OwnedBackupRestoration(creation,control);
    const inventory={availability:'available',complete:true,totalRecognized:1,otherCandidateCount:0,key:'present_structurally',operation:'not_available_from_web',
      entries:[{label:base.source.source.label,sizeBytes:base.source.sizeBytes,modifiedAt:base.source.createdAt,checksum:'present',verification:'not_verified'}]};
    const app=Fastify(${shortHttpTimeout?"{connectionTimeout:500}":"{}"});await registerBackupMaintenanceRoutes(app,{trustedRuntime:{backupCreation:creationRuntime,ownedBackupRestoration:control},
      backupInventory:async()=>inventory,budgetContext:{firstBudgetCreationPending:async()=>false,getActiveBudgetKey:()=>base.contextKey}},()=>movementContext);
    const httpBase=await app.listen({host:'127.0.0.1',port:0});
    async function http(path,payload){const r=await fetch(httpBase+path,{method:payload===undefined?'GET':'POST',...(payload===undefined?{}:{headers:{'content-type':'application/json'},body:JSON.stringify(payload)})});return {status:r.status,body:await r.json()};}
    process.on('message',async message=>{
      if(message.kind==='test-close'){control.close();await app.close();process.disconnect();return;}
      if(message.kind==='test-owned-advance-auth'){offset+=message.elapsed;process.send({kind:'test-owned-auth-advanced'});return;}
      if(message.kind!=='test-owned')return;
      let value=null;
      try{
        switch(message.action){
          case 'http-list':value=await http('/api/v1/backups/status');break;
          case 'http-preview':value=await http('/api/v1/backups/restore/preview',{expectedMovementContext:movementContext,archiveSelectionId:f.review.archiveSelectionId});break;
          case 'http-commit':value=await http('/api/v1/backups/restore/commit',{expectedMovementContext:movementContext,reviewToken:message.token,confirmed:message.confirmed});break;
          case 'brand':value={forgedRejected,wrongBootRejected};break;
          case 'list':value=await restoration.capability({...inventory,otherCandidateCount:message.other??0});break;
          case 'preview':review=await restoration.preview(movementContext,message.id??f.review.archiveSelectionId);value=review;break;
          case 'reserve':reserved=await restoration.reserve(message.expected??base.expectedMovementContext,message.token??review?.reviewToken);value={operationId:reserved.operationId,pending:creation.pending()};break;
          case 'deliver-clone':restoration.deliverAfterResponse(structuredClone(reserved));value=true;break;
          case 'deliver':restoration.deliverAfterResponse(reserved);restoration.deliverAfterResponse(reserved);value=true;break;
          case 'context':movementContext=message.value;value=true;break;
          case 'authority':runtimeFingerprint=message.value;value=true;break;
          case 'expire':offset+=121000;value=true;break;
          case 'gate':holder=creation.acquireMaintenance();value=Boolean(holder);break;
          case 'release':creation.finishMaintenance(holder);value=true;break;
          case 'creation':await creation.preview(movementContext);value=true;break;
          case 'transport-close':control.close();value=true;break;
        }
      }catch{value=null;}
      process.send({kind:'test-owned-result',value});
    });
    process.send({kind:'test-ready'});
  `;
}
describe('dormant owned restoration controller over actual child IPC',()=>{
  async function start(mode='valid'){
    const f=fixture(),child=await childFor(ownedControllerChildSource(f,mode==='slow-http')),accepted:BackupRestorationReservation[]=[];
    const stats={lists:0,reviews:0};
    const parent=attachOwnedRestoreParentIpc(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId,
      listSelections:async()=>{
        stats.lists++;
        const label=mode==='wrong-list'?f.reservation.source.source.label.replace('20261226','20261225'):f.reservation.source.source.label;
        return [{label,archiveSelectionId:f.review.archiveSelectionId}];
      },prepareReview:async(review,proof)=>{
        stats.reviews++;
        consumeOwnedRestoreReviewRequest(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},review,proof);
        if(mode==='rejected-http')throw Error('private-source-failure');
        if(mode==='slow-http')await new Promise(resolve=>setTimeout(resolve,1_200));
        if(mode==='slow-authentication'||mode==='beyond-authentication'){
          const advanced=waitMessage(child,'test-owned-auth-advanced');child.send({kind:'test-owned-advance-auth',elapsed:mode==='slow-authentication'?130_000:181_000});await advanced;
        }
        const result=structuredClone(f.reservation);
        const reservation={...result,operationId:review.operationId,contextKey:review.contextKey,expectedMovementContext:review.expectedMovementContext,
          ...(mode==='wrong-authority'?{runtimeFingerprint:'9'.repeat(64)}:{}),
          ...(mode==='wrong-source'?{source:{...result.source,source:{...result.source.source,label:result.source.source.label.replace('20261226','20261225')}}}:{})};
        return parseBackupRestorationReservation(reservation);
      },afterReservation:(reservation,review,proof)=>{
        consumeOwnedRestoreReservationDelivery(child,{ownerBootId:f.ownerBootId,apiBootId:f.apiBootId},reservation,review,proof);
        accepted.push(reservation);
      }});
    async function call(action:string,fields:Record<string,unknown>={}){
      const response=waitMessage(child,'test-owned-result');child.send({kind:'test-owned',action,...fields});return (await response).value;
    }
    return {f,parent,accepted,stats,call,close:async()=>{parent.close();await finish(child);}};
  }
  it('starts user confirmation validity after a slow authenticated archive review, not before it',async()=>{
    const x=await start('slow-authentication');
    try{
      await x.parent.enable();expect(await x.call('list')).toMatchObject({available:true});
      const preview=await x.call('preview') as {operationId:string;reviewToken:string};
      expect(preview).toMatchObject({scope:'replace_all_actual_and_personal_budget',expiresInSeconds:120});
      expect(x.accepted).toEqual([]);expect(x.stats.reviews).toBe(1);
      expect(await x.call('reserve')).toEqual({operationId:preview.operationId,pending:true});
      expect(await x.call('deliver')).toBe(true);expect(x.accepted).toHaveLength(1);
      expect(await x.call('reserve')).toBeNull();
    }finally{await x.close();}
  },20_000);
  it('refuses a response beyond the bounded authentication deadline and cannot reserve or deliver it',async()=>{
    const x=await start('beyond-authentication');
    try{
      await x.parent.enable();expect(await x.call('list')).toMatchObject({available:true});
      expect(await x.call('preview')).toBeNull();expect(await x.call('reserve')).toBeNull();
      expect(await x.call('deliver')).toBe(true);expect(x.accepted).toEqual([]);expect(x.stats.reviews).toBe(1);
    }finally{await x.close();}
  },20_000);
  it('keeps only the authenticated archive preview alive beyond the ordinary HTTP socket inactivity deadline',async()=>{
    const x=await start('slow-http');
    try{
      await x.parent.enable();expect(await x.call('http-list')).toMatchObject({status:200});
      const preview=await x.call('http-preview');expect(preview).toMatchObject({status:200,body:{data:{expiresInSeconds:120}}});
      expect(x.accepted).toEqual([]);expect(x.stats.reviews).toBe(1);
    }finally{await x.close();}
  },20_000);
  it('returns the bounded public refusal for an exact parent rejection over the real HTTP entrypoint',async()=>{
    const x=await start('rejected-http');
    try{
      await x.parent.enable();expect(await x.call('http-list')).toMatchObject({status:200,body:{data:{restoration:{available:true}}}});
      let observed:unknown='pending';const reply=x.call('http-preview').then(value=>{observed=value;});
      await vi.waitFor(()=>expect(observed).toMatchObject({status:422,body:{error:{code:'RESTORE_SOURCE_NOT_VERIFIED'}}}),{timeout:1000});await reply;
      expect(JSON.stringify(observed)).not.toContain('private-source-failure');
      expect(x.parent.state).toBe('closed');expect(x.stats.reviews).toBe(1);
      expect(await x.call('http-commit',{token:randomUUID(),confirmed:true})).toMatchObject({status:409});
      expect(await x.call('http-list')).toMatchObject({status:200,body:{data:{restoration:{available:false}}}});
      expect(x.accepted).toEqual([]);
    }finally{await x.close();}
  },20_000);
  it('registers guarded owned restoration routes and dispatches only after an exact real HTTP 202 response',async()=>{
    const x=await start();
    try{
      await x.parent.enable();const inventory=await x.call('http-list');
      expect(inventory).toMatchObject({status:200,body:{data:{restoration:{available:true,selections:[{archiveSelectionId:x.f.review.archiveSelectionId}]}}}});
      const preview=await x.call('http-preview') as {status:number;body:{data:{reviewToken:string;operationId:string}}};
      expect(preview.status).toBe(200);expect(x.accepted).toEqual([]);
      expect(await x.call('http-commit',{token:preview.body.data.reviewToken,confirmed:false})).toMatchObject({status:400});
      expect(x.accepted).toEqual([]);
      expect(await x.call('http-commit',{token:preview.body.data.reviewToken,confirmed:true})).toMatchObject({status:202,body:{data:{operationId:preview.body.data.operationId,request:'submitted'}}});
      await vi.waitFor(()=>expect(x.accepted).toHaveLength(1));
      expect(await x.call('http-commit',{token:preview.body.data.reviewToken,confirmed:true})).toMatchObject({status:409});
      expect(x.accepted).toHaveLength(1);
    }finally{await x.close();}
  },20_000);
  it('only genuine child/boot, selected source and exact one-use settled delivery can reserve',async()=>{
    const x=await start();
    try{
      expect(await x.call('brand')).toEqual({forgedRejected:true,wrongBootRejected:true});
      expect(await x.call('list')).toMatchObject({available:false});expect(x.stats.lists).toBe(0);
      await x.parent.enable();
      expect(await x.call('list',{other:1})).toMatchObject({available:false,reason:'inventory_unavailable'});expect(x.stats.lists).toBe(0);
      expect(await x.call('list')).toMatchObject({available:true,selections:[{label:x.f.reservation.source.source.label,archiveSelectionId:x.f.review.archiveSelectionId}]});
      const preview=await x.call('preview') as {operationId:string;reviewToken:string};
      expect(preview).toMatchObject({scope:'replace_all_actual_and_personal_budget',source:{schemaVersion:4,sizeBytes:64}});
      expect(x.stats.reviews).toBe(1);expect(x.accepted).toEqual([]);
      expect(await x.call('reserve',{token:randomUUID()})).toBeNull();
      expect(await x.call('reserve')).toEqual({operationId:preview.operationId,pending:true});expect(x.accepted).toEqual([]);
      expect(await x.call('creation')).toBeNull();
      expect(await x.call('deliver-clone')).toBe(true);expect(x.accepted).toEqual([]);
      expect(await x.call('deliver')).toBe(true);expect(x.accepted).toHaveLength(1);
      expect(await x.call('reserve')).toBeNull();expect(x.parent.state).toBe('accepted');
      expect(await x.call('deliver')).toBe(true);expect(x.accepted).toHaveLength(1);
    }finally{await x.close();}
  },20_000);
  it.each(['wrong-list','wrong-authority','wrong-source'])('refuses %s without any reservation delivery',async mode=>{
    const x=await start(mode);
    try{
      await x.parent.enable();const capable=await x.call('list');
      if(mode==='wrong-list'){expect(capable).toMatchObject({available:false});expect(x.stats.reviews).toBe(0);}
      else{expect(capable).toMatchObject({available:true});expect(await x.call('preview')).toBeNull();expect(x.stats.reviews).toBe(1);}
      expect(await x.call('reserve')).toBeNull();expect(x.accepted).toEqual([]);
    }finally{await x.close();}
  },20_000);
  it.each(['context','authority','expire','gate','transport-close'])('consumes attempted confirmation when %s changed and cannot replay',async mode=>{
    const x=await start();
    try{
      await x.parent.enable();expect(await x.call('list')).toMatchObject({available:true});
      expect(await x.call('preview')).toMatchObject({scope:'replace_all_actual_and_personal_budget'});
      expect(await x.call(mode,{value:'9'.repeat(64)})).toBe(true);
      expect(await x.call('reserve')).toBeNull();expect(x.accepted).toEqual([]);
      if(mode==='context')await x.call('context',{value:x.f.reservation.expectedMovementContext});
      if(mode==='authority')await x.call('authority',{value:x.f.reservation.runtimeFingerprint});
      if(mode==='gate')await x.call('release');
      expect(await x.call('reserve')).toBeNull();expect(x.accepted).toEqual([]);
      expect(x.stats.reviews).toBe(1);
    }finally{await x.close();}
  },20_000);
});
