import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { attachOwnedBackupParentIpc } from './maintenance-backup-ipc.mjs';

const authority={available:true,reason:'ready',runtimeFingerprint:'a'.repeat(64),maintenanceFingerprint:'b'.repeat(64)};
const fixtureParser=value=>structuredClone(value); // bridge uses real strict production parsers at composition
function waitMessage(child,kind) {
  return new Promise(resolve=>{const onMessage=message=>{if(message?.kind!==kind)return;child.off('message',onMessage);resolve(message);};child.on('message',onMessage);});
}
test('exact child receives live parent authority only after explicit enable and reservation delivered once', {timeout:20_000},async t=>{
  const ownerBootId=randomUUID(),apiBootId=randomUUID(),operationId=randomUUID();
  const url=new URL('./maintenance-backup-ipc.mjs',import.meta.url).href;
  const source=`
    import {createOwnedBackupChildIpc} from ${JSON.stringify(url)};
    const control=createOwnedBackupChildIpc({ownerBootId:${JSON.stringify(ownerBootId)},apiBootId:${JSON.stringify(apiBootId)},parseAuthority:x=>x,parseReservation:x=>x,readFilesystem:async()=>({available:false})});
    process.on('message',async message=>{
      if(message.kind==='test-authority') process.send({kind:'test-authority-reply',value:await control.runtime.readAuthority()});
      if(message.kind==='test-accept'){const reservation={ownerBootId:${JSON.stringify(ownerBootId)},apiBootId:${JSON.stringify(apiBootId)},operationId:${JSON.stringify(operationId)}};control.runtime.afterResponse(reservation);control.runtime.afterResponse(reservation);process.send({kind:'test-finished'});}
      if(message.kind==='test-close'){control.close();process.disconnect();}
    });
    process.send({kind:'test-ready'});
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',source],{stdio:['ignore','ignore','pipe','ipc'],env:{PATH:process.env.PATH}});
  t.after(()=>{if(child.connected)child.disconnect();});
  const originalSend=child.send.bind(child);
  const authorityCallbacks=[];
  child.send=(message,...args)=>message.kind==='owned-api-backup-authority'
    ? originalSend(message,error=>{authorityCallbacks.push(()=>args[0](error));})
    : originalSend(message,...args);
  await waitMessage(child,'test-ready');
  let reads=0,accepted=[];
  const parent=attachOwnedBackupParentIpc(child,{ownerBootId,apiBootId,parseAuthority:fixtureParser,parseReservation:fixtureParser,
    readAuthority:async()=>{reads++;return authority;},afterReservation:reservation=>accepted.push(reservation)});
  const first=waitMessage(child,'test-authority-reply');child.send({kind:'test-authority'});assert.deepEqual((await first).value,{available:false,reason:'owner_unverified'});assert.equal(reads,0);
  await parent.enable();
  const live=waitMessage(child,'test-authority-reply');child.send({kind:'test-authority'});assert.deepEqual((await live).value,authority);assert.equal(reads,1);
  const followup=waitMessage(child,'test-authority-reply');child.send({kind:'test-authority'});assert.deepEqual((await followup).value,authority);assert.equal(reads,2);
  for(const callback of authorityCallbacks.splice(0))callback();
  // A stale generation cannot cause a second authority read.
  child.send({version:1,kind:'owned-api-backup-authority',apiBootId:randomUUID(),requestId:randomUUID(),authority});
  const done=waitMessage(child,'test-finished');child.send({kind:'test-accept'});await done;
  assert.deepEqual(accepted,[{ownerBootId,apiBootId,operationId}]);
  const pending=waitMessage(child,'test-authority-reply');child.send({kind:'test-authority'});assert.deepEqual((await pending).value,{available:false,reason:'maintenance_pending'});assert.equal(reads,2);
  parent.close();const exit=once(child,'exit');child.send({kind:'test-close'});assert.deepEqual(await exit,[0,null]);
});
test('wrong boot, mismatched reservation and malformed duplicate cannot invoke parent action', {timeout:20_000},async t=>{
  const ownerBootId=randomUUID(),apiBootId=randomUUID(),operationId=randomUUID();
  const source=`
    process.on('message',message=>{
      if(message.kind==='owned-api-backup-enable')process.send({version:1,kind:'owned-api-backup-enabled',apiBootId:${JSON.stringify(apiBootId)},ownerBootId:${JSON.stringify(ownerBootId)}});
      if(message.kind==='test-send'){
        process.send({version:1,kind:'owned-api-backup-reservation',apiBootId:${JSON.stringify(randomUUID())},reservation:{operationId:${JSON.stringify(operationId)},ownerBootId:${JSON.stringify(ownerBootId)},apiBootId:${JSON.stringify(apiBootId)}}});
        process.send({version:1,kind:'owned-api-backup-reservation',apiBootId:${JSON.stringify(apiBootId)},reservation:{operationId:${JSON.stringify(operationId)},ownerBootId:${JSON.stringify(randomUUID())},apiBootId:${JSON.stringify(apiBootId)}}});
        process.send({version:1,kind:'owned-api-backup-reservation',apiBootId:${JSON.stringify(apiBootId)},reservation:{operationId:${JSON.stringify(operationId)},ownerBootId:${JSON.stringify(ownerBootId)},apiBootId:${JSON.stringify(apiBootId)}}});
        process.send({kind:'test-finished'});
      }
      if(message.kind==='test-close')process.disconnect();
    });
    process.send({kind:'test-ready'});
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',source],{stdio:['ignore','ignore','pipe','ipc'],env:{PATH:process.env.PATH}});
  t.after(()=>{if(child.connected)child.disconnect();});
  await waitMessage(child,'test-ready');
  const accepted=[];
  const parent=attachOwnedBackupParentIpc(child,{ownerBootId,apiBootId,parseAuthority:fixtureParser,parseReservation:fixtureParser,
    readAuthority:async()=>authority,afterReservation:reservation=>accepted.push(reservation)});
  await parent.enable();
  const done=waitMessage(child,'test-finished');child.send({kind:'test-send'});await done;
  assert.equal(parent.state,'closed');assert.equal(accepted.length,0);
  const exit=once(child,'exit');child.send({kind:'test-close'});assert.deepEqual(await exit,[0,null]);
});
