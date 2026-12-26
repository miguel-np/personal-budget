import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createMaintenanceSupervisor } from './maintenance-supervisor.mjs';
import { withActualRuntimeLock } from './actual-runtime-lock.mjs';
import { bindOwnedTransport, connectVerifiedOwner } from './maintenance-owner-transport.mjs';

const supported=process.platform==='linux';
const operationId='c0d3d5c1-c734-41aa-b098-0f76e3888c01';
const context='synthetic-context-only';
const uri=name=>pathToFileURL(resolve(import.meta.dirname,name)).href;
const source=`
  import Fastify from 'fastify';
  import {ownerServerTlsOptions,acceptOwnedSocket} from ${JSON.stringify(uri('maintenance-owner-transport.mjs'))};
  import {createMaintenanceAdmission,registerMaintenanceAdmissionHooks} from ${JSON.stringify(uri('maintenance-admission.mjs'))};
  let app,admission,operationId;
  const held=Promise.withResolvers();
  process.on('disconnect',()=>{process.exitCode=0;});
  process.on('message',async(message,socket)=>{
    try{
      if(message.kind==='fixture-initialize'&&!app){
        operationId=message.operationId;
        app=Fastify({logger:false,https:ownerServerTlsOptions(Buffer.from(message.key,'hex'))});
        admission=createMaintenanceAdmission();
        registerMaintenanceAdmissionHooks(app,admission);
        app.post('/api/v1/budgets/active',async()=>{process.send({kind:'fixture-held'});await held.promise;return {settled:true};});
        app.post('/api/v1/backups/fixture-intent',async(_req,reply)=>reply.code(202).send({accepted:true}));
        app.get('/api/v1/fixture-context',async()=>({context:${JSON.stringify(context)}}));
        app.addHook('onResponse',async(req,reply)=>{
          if(req.url==='/api/v1/backups/fixture-intent'&&reply.statusCode===202){
            process.send({version:1,kind:'backup',operationId});
          }
        });
        app.addHook('onClose',async()=>process.send({kind:'fixture-app-closed'}));
        await app.ready(); process.send({kind:'fixture-ready'});
      }else if(message.kind==='fixture-release'){
        held.resolve();
      }else if(message.kind==='fixture-drain'){
        if(await admission.drain(message.timeout))process.send({version:1,kind:'backup-drained',operationId});
        else process.send({kind:'fixture-drain-failed'});
      }else if(message.kind==='fixture-close'){
        await app.close();
        // A synthetic context close, not the actual ledger/SDK.
        process.send({version:1,kind:'backup-closed',operationId},()=>process.disconnect());
      }else if(app)acceptOwnedSocket(app.server,message,socket);
    }catch{process.send({kind:'fixture-failed'});}
  });
`;

async function bounded(promise){
  let timer;
  try { return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Synthetic lifecycle timeout.')),8_000);})]); }
  finally {clearTimeout(timer);}
}
function waitMessage(child,kind){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>finish(new Error('Synthetic child acknowledgement timeout.')),8_000);
    const received=message=>{
      if(message?.kind==='fixture-failed'||message?.kind==='fixture-drain-failed')finish(new Error('Synthetic child rejected the lifecycle.'));
      else if(message?.kind===kind)finish(null,message);
    };
    const exited=()=>finish(new Error('Synthetic child exited before acknowledgement.'));
    function finish(error,message){
      clearTimeout(timer);child.off('message',received);child.off('exit',exited);
      if(error)reject(error);else resolve(message);
    }
    child.on('message',received);child.once('exit',exited);
  });
}
async function ownedFixture(){
  const key=randomBytes(32);
  const child=spawn(process.execPath,['--input-type=module','-e',source],{stdio:['ignore','ignore','ignore','ipc'],env:{},windowsHide:true});
  const exited=once(child,'exit');
  let transport;
  try {
    const ready=waitMessage(child,'fixture-ready');
    child.send({kind:'fixture-initialize',key:key.toString('hex'),operationId});
    await ready;
    transport=await bindOwnedTransport(child);
    assert.equal(transport.open(child),true);
    return {child,exited,key,transport,async dispose(){
      await transport.close();
      if(child.connected){
        child.send({kind:'fixture-release'});
        const closed=waitMessage(child,'backup-closed');
        child.send({kind:'fixture-close'});
        await closed.catch(()=>{if(child.connected)child.disconnect();});
      }
      await exited;
    }};
  }catch(error){await transport?.close();if(child.connected)child.disconnect();await exited;throw error;}
}
async function sendHttp(fixture,path,method='GET',mayForward=()=>true){
  const socket=await connectVerifiedOwner({port:fixture.transport.port,key:fixture.key},mayForward);
  const body=method==='POST'?'{}':'';
  socket.write(method+' '+path+' HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n'+
    (body?'Content-Type: application/json\r\nContent-Length: '+body.length+'\r\n':'')+'\r\n'+body);
  let result='';
  for await(const chunk of socket)result+=chunk.toString();
  return result;
}
function portRefused(port){
  return new Promise(resolve=>{
    const socket=connect({host:'127.0.0.1',port});
    socket.once('error',error=>{socket.destroy();resolve(error.code==='ECONNREFUSED');});
    socket.once('connect',()=>{socket.destroy();resolve(false);});
    socket.setTimeout(1_000,()=>{socket.destroy();resolve(false);});
  });
}

test('actual synthetic Fastify child drains held transition, retires parent endpoint, proves graceful exit and rotates owner under shared lock', {skip:!supported,timeout:25_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'pb-owner-lifecycle-'));
  await mkdir(join(root,'.local','hardened'),{recursive:true,mode:0o700});
  let first,next;
  let forwarding=true,archiveCalls=0,appClosed=false;
  try{
    first=await ownedFixture();
    first.child.on('message',message=>{if(message.kind==='fixture-app-closed')appClosed=true;});
    const oldPort=first.transport.port;
    const verifyContext=async(candidate)=>{
      if(candidate!==next?.child)return false;
      const response=await sendHttp(next,'/api/v1/fixture-context');
      return response.includes('HTTP/1.1 200 OK')&&response.includes(context);
    };
    const drainStarted=Promise.withResolvers();
    const supervisor=createMaintenanceSupervisor(first.child,{
      withLock:run=>withActualRuntimeLock(root,run),
      preflight:async()=>true,
      pauseForwarding:async()=>{forwarding=false;await first.transport.pause();return true;},
      drain:async id=>{
        drainStarted.resolve();
        const reply=waitMessage(first.child,'backup-drained');
        first.child.send({kind:'fixture-drain',timeout:5_000});
        const message=await reply;
        assert.equal(message.operationId,id);
        return {owner:first.child,message};
      },
      stopGracefully:async id=>{
        await first.transport.close();
        const reply=waitMessage(first.child,'backup-closed');
        first.child.send({kind:'fixture-close'});
        const message=await reply;
        const [exitCode,signal]=await first.exited;
        assert.equal(message.operationId,id);
        assert.equal(appClosed,true);
        return {owner:first.child,message,exitCode,signal};
      },
      isApiPortRefused:()=>portRefused(oldPort),
      archive:async()=>{
        assert.equal(forwarding,false);
        assert.equal(appClosed,true);
        assert.deepEqual(await first.exited,[0,null]);
        assert.equal(await portRefused(oldPort),true);
        await assert.rejects(withActualRuntimeLock(root,async()=>assert.fail('competing operation ran')),/already exists/u);
        archiveCalls++;return true;
      },
      verifyActualReady:async()=>true,
      restartOwnedApi:async()=>{next=await ownedFixture();return next.child;},
      verifyApiContextReady:verifyContext,
      resumeForwarding:async candidate=>{
        if(!await verifyContext(candidate))return false;
        // The same lock can now be acquired only after the prior lifecycle released it.
        await withActualRuntimeLock(root,async()=>{});
        forwarding=true;return true;
      },
    });
    const accepted=Promise.withResolvers();
    first.child.on('message',message=>{
      if(message.kind==='backup')accepted.resolve(supervisor.receive(first.child,message));
    });
    const heldEntered=waitMessage(first.child,'fixture-held');
    const held=sendHttp(first,'/api/v1/budgets/active','POST',()=>forwarding);
    await heldEntered;
    const intent=await sendHttp(first,'/api/v1/backups/fixture-intent','POST',()=>forwarding);
    assert.match(intent,/HTTP\/1\.1 202 Accepted/u);
    assert.equal(await bounded(accepted.promise),true);
    await bounded(drainStarted.promise);
    assert.equal(supervisor.status().phase,'draining');
    assert.equal(archiveCalls,0);
    assert.equal(forwarding,false);
    await assert.rejects(sendHttp(first,'/api/v1/fixture-context','GET',()=>forwarding),/Owned maintenance channel unavailable/u);
    first.child.send({kind:'fixture-release'});
    assert.match(await held,/HTTP\/1\.1 200 OK/u);
    await supervisor.settled();
    assert.deepEqual(supervisor.status(),{operationId,phase:'complete',archive:'verified',runtime:'available'});
    assert.equal(archiveCalls,1);
    assert.equal(forwarding,true);
    assert.equal(supervisor.receive(first.child,{version:1,kind:'backup',operationId}),false);
    assert.notDeepEqual(first.key,next.key);
    await assert.rejects(connectVerifiedOwner({port:next.transport.port,key:first.key},()=>forwarding),/Owned maintenance channel unavailable/u);
    assert.match(await sendHttp(next,'/api/v1/fixture-context','GET',()=>forwarding),new RegExp(context,'u'));
  }finally{await first?.dispose();await next?.dispose();await rm(root,{recursive:true,force:true});}
});

test('held transition timeout leaves exact owner gate terminal, never stops or archives or retries', {skip:!supported,timeout:15_000},async()=>{
  let first;
  let forwarding=true,archiveCalls=0,stopCalls=0;
  try{
    first=await ownedFixture();
    const supervisor=createMaintenanceSupervisor(first.child,{
      withLock:async run=>run(),
      preflight:async()=>true,
      pauseForwarding:async()=>{forwarding=false;await first.transport.pause();return true;},
      drain:async()=>{
        const reply=waitMessage(first.child,'backup-drained');
        first.child.send({kind:'fixture-drain',timeout:20});
        try{return {owner:first.child,message:await reply};}catch{return null;}
      },
      stopGracefully:async()=>{stopCalls++;return null;},
      isApiPortRefused:async()=>false,
      archive:async()=>{archiveCalls++;return true;},
      verifyActualReady:async()=>false,
      restartOwnedApi:async()=>null,
      verifyApiContextReady:async()=>false,
      resumeForwarding:async()=>false,
    });
    const entered=waitMessage(first.child,'fixture-held');
    const held=sendHttp(first,'/api/v1/budgets/active','POST',()=>forwarding);
    await entered;
    assert.equal(supervisor.receive(first.child,{version:1,kind:'backup',operationId}),true);
    await bounded(supervisor.settled());
    assert.deepEqual(supervisor.status(),{operationId,phase:'failed',archive:'not-started',runtime:'unknown'});
    assert.equal(stopCalls,0);assert.equal(archiveCalls,0);assert.equal(forwarding,false);
    assert.equal(first.child.connected,true,'the actual synthetic child was not forcibly stopped');
    assert.equal(await portRefused(first.transport.port),false,'a still-bound private endpoint is not stopped');
    assert.equal(supervisor.receive(first.child,{version:1,kind:'backup',operationId}),false);
    first.child.send({kind:'fixture-release'});
    assert.match(await held,/HTTP\/1\.1 200 OK/u);
    assert.equal(supervisor.status().phase,'failed');
    assert.equal(archiveCalls,0);
  }finally{await first?.dispose();}
});
