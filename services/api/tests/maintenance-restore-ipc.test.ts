import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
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
    let reviewed;
    process.on('message',async message=>{
      if(message.kind==='test-review'){
        try{reviewed=await control.review(${JSON.stringify(f.review)});process.send({kind:'test-reviewed',value:reviewed});}
        catch{process.send({kind:'test-reviewed',value:null});}
      }
      if(message.kind==='test-accept'){control.afterResponse(reviewed);control.afterResponse(reviewed);process.send({kind:'test-finished'});}
      if(message.kind==='test-close'){control.close();process.disconnect();}
    });
    process.send({kind:'test-ready'});
  `;
}
describe('dormant distinct restore IPC with actual child processes',()=>{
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

});
