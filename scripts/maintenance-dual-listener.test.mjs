import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Agent, request } from 'node:http';
import { connect } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { bindOwnedTransport, connectVerifiedOwner } from './maintenance-owner-transport.mjs';

const active = process.platform === 'linux';
const operationId = 'c0d3d5c1-c734-41aa-b098-0f76e3888c01';
const token = 'c'.repeat(64);
const bearer = 'Bearer ' + token;
const basic = 'Basic ' + Buffer.from('budget:' + token).toString('base64');
// Header only; no connection is made to an actual daily frontend or API port.
const frontendOrigin = 'http://127.0.0.1:4173';
const uri = name => pathToFileURL(resolve(import.meta.dirname, name)).href;
const source = `
  import Fastify from 'fastify';
  import {createServer as createHttpServer} from 'node:http';
  import {createServer as createHttpsServer} from 'node:https';
  import {ownerServerTlsOptions,acceptOwnedSocket} from ${JSON.stringify(uri('maintenance-owner-transport.mjs'))};
  import {createMaintenanceAdmission,registerMaintenanceAdmissionHooks} from ${JSON.stringify(uri('maintenance-admission.mjs'))};
  import {validateRequestBoundary} from ${JSON.stringify(uri('../services/api/src/request-boundary.ts'))};
  import {acceptsLocalCredential,localAccessChallenge} from ${JSON.stringify(uri('../packages/app-config/src/local-access.ts'))};
  let app,secondary,admission,operationId,token,closeStarted=false,appClosed=false,writes=0;
  const directSockets=new Set(),rawSockets=new Set(),secureSockets=new Set();
  const holds={direct:Promise.withResolvers(),private:Promise.withResolvers()};
  function track(set,socket){
    set.add(socket);socket.once('close',()=>set.delete(socket));
  }
  function applyHttpOptions(server,options){
    server.keepAliveTimeout=options.keepAliveTimeout;
    server.requestTimeout=options.requestTimeout;
    server.setTimeout(options.connectionTimeout);
    server.maxRequestsPerSocket=options.maxRequestsPerSocket??0;
  }
  function configOf(server){return {keepAliveTimeout:server.keepAliveTimeout,requestTimeout:server.requestTimeout,timeout:server.timeout,maxRequestsPerSocket:server.maxRequestsPerSocket};}
  function waitClosed(set){
    return Promise.all([...set].map(socket=>socket.destroyed&&!set.has(socket)?Promise.resolve():new Promise(resolve=>socket.once('close',resolve))));
  }
  async function closeBoth(){
    if(closeStarted)return;
    closeStarted=true;
    if(admission.state!=='drained')throw new Error('Unconfirmed drain.');
    // No application work remains; idle HTTP and incomplete TLS connections
    // are network handles only. No process signal is used as completion proof.
    const directClosed=waitClosed(directSockets);
    const rawClosed=waitClosed(rawSockets);
    const secureClosed=waitClosed(secureSockets);
    secondary.closeIdleConnections();
    for(const socket of [...rawSockets,...secureSockets])socket.destroy();
    await Promise.all([app.close(),directClosed,rawClosed,secureClosed]);
    if(app.server.listening||!appClosed||directSockets.size||rawSockets.size||secureSockets.size)throw new Error('Unconfirmed dual closure.');
    process.send({kind:'fixture-closed-evidence',direct:directSockets.size,raw:rawSockets.size,secure:secureSockets.size,appClosed,writes});
    process.send({version:1,kind:'backup-closed',operationId},()=>process.disconnect());
  }
  process.on('disconnect',()=>{process.exitCode=0;});
  process.on('message',async(message,socket)=>{
    try{
      if(message.kind==='fixture-initialize'&&!app){
        operationId=message.operationId;token=message.token;
        const key=Buffer.from(message.key,'hex'), accept=acceptsLocalCredential(token);
        app=Fastify({
          logger:false,bodyLimit:1048576,connectionTimeout:30000,requestTimeout:30000,routerOptions:{maxParamLength:128},forceCloseConnections:true,
          serverFactory:(handler,options)=>{
            const primary=createHttpServer(handler);
            secondary=createHttpsServer(ownerServerTlsOptions(key),handler);
            for(const server of [primary,secondary])applyHttpOptions(server,options);
            primary.on('connection',socket=>track(directSockets,socket));
            secondary.on('secureConnection',socket=>track(secureSockets,socket));
            return primary;
          },
        });
        // Fastify attaches the reviewed default clientError handler only to
        // app.server. Mirror it here only for this feasibility fixture.
        for(const listener of app.server.listeners('clientError'))secondary.on('clientError',listener);
        app.addHook('onRequest',async(req,reply)=>{
          const boundary=validateRequestBoundary({
            method:req.method,headers:req.headers,rawHeaders:req.raw.rawHeaders,
            allowedOrigins:[${JSON.stringify(frontendOrigin)}],apiPort:req.raw.socket.localPort,environment:'production',
          });
          if(!boundary.allowed)return reply.code(boundary.statusCode).send({error:{code:boundary.code}});
          if(!accept(req.headers.authorization))return reply.code(401).header('www-authenticate',localAccessChallenge).send({error:{code:'AUTH_REQUIRED'}});
        });
        admission=createMaintenanceAdmission();
        registerMaintenanceAdmissionHooks(app,admission);
        app.get('/api/v1/fixture-context',async()=>({writes}));
        app.post('/api/v1/budgets/active',async()=>{
          process.send({kind:'fixture-held-direct'});
          await holds.direct.promise;writes++;return {writes};
        });
        app.post('/api/v1/import/commit',async()=>{
          process.send({kind:'fixture-held-private'});
          await holds.private.promise;writes++;return {writes};
        });
        app.addHook('onClose',async()=>{appClosed=true;});
        const direct=await app.listen({host:'127.0.0.1',port:0});
        process.send({kind:'fixture-ready',port:Number(new URL(direct).port),direct:configOf(app.server),private:configOf(secondary)});
      }else if(message.kind==='fixture-drain'){
        const drained=admission.drain(5000);
        process.send({kind:'fixture-draining'});
        if(await drained)process.send({version:1,kind:'backup-drained',operationId});
        else process.send({kind:'fixture-failed'});
      }else if(message.kind==='fixture-release-direct')holds.direct.resolve();
      else if(message.kind==='fixture-release-private')holds.private.resolve();
      else if(message.kind==='fixture-close')await closeBoth();
      else if(message.kind==='fixture-cleanup'){
        holds.direct.resolve();holds.private.resolve();
        if(admission.state==='open')await admission.drain(2000);
        if(admission.state==='drained')await closeBoth();
        else process.disconnect();
      }else if(app&&socket){
        track(rawSockets,socket);
        if(acceptOwnedSocket(secondary,message,socket))process.send({kind:'fixture-socket-accepted'});
      }
    }catch{process.send({kind:'fixture-failed'});}
  });
`;

function waitMessage(child,kind){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>finish(new Error('Synthetic dual listener acknowledgement timeout.')),8_000);
    const received=message=>{
      if(message?.kind==='fixture-failed')finish(new Error('Synthetic child rejected the dual lifecycle.'));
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

function directRequest(port,path,{method='GET',authorization=bearer,agent=false,body}={}){
  return new Promise((resolve,reject)=>{
    const req=request({
      host:'127.0.0.1',port,path,method,agent,
      headers:{...(authorization?{Authorization:authorization}:{}),...(body===undefined?{}:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)})},
    },res=>{
      let text='';res.on('data',chunk=>{text+=chunk;});res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(text),headers:res.headers}));
    });
    req.on('error',reject);req.end(body);
  });
}

async function mcpRead(port){
  // The actual MCP HTTP reader, with an explicit inert loopback fixture URL
  // and a synthetic credential, not an actual MCP client or user's budget.
  const readSource=`
    import {api} from ${JSON.stringify(uri('../services/mcp/api-reader.mjs'))};
    try{const payload=await api('/api/v1/fixture-context');console.log(JSON.stringify({ok:true,payload}));}
    catch{console.log(JSON.stringify({ok:false}));}
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',readSource],{
    stdio:['ignore','pipe','ignore'],env:{PERSONAL_BUDGET_API_URL:'http://127.0.0.1:'+port,APP_ACCESS_TOKEN:token,PERSONAL_BUDGET_MCP_API_TIMEOUT_MS:'1000'},
  });
  const exited=once(child,'exit');let output='';
  for await(const chunk of child.stdout)output+=chunk.toString();
  assert.deepEqual(await exited,[0,null]);
  return JSON.parse(output);
}

function secureRequest(socket,path,{method='GET',authorization=basic,origin=frontendOrigin,body,close=false}={}){
  return new Promise((resolve,reject)=>{
    let bytes=Buffer.alloc(0);
    const timer=setTimeout(()=>finish(new Error('Synthetic private HTTP response timeout.')),8_000);
    const onData=chunk=>{
      bytes=Buffer.concat([bytes,chunk]);
      const end=bytes.indexOf('\r\n\r\n');
      if(end<0)return;
      const headers=bytes.subarray(0,end).toString();
      const length=Number(/(?:^|\r\n)content-length: (\d+)/iu.exec(headers)?.[1]);
      if(!Number.isSafeInteger(length)||bytes.length<end+4+length)return;
      const status=Number(/^HTTP\/1\.1 (\d+)/u.exec(headers)?.[1]);
      finish(null,{status,body:JSON.parse(bytes.subarray(end+4,end+4+length).toString()),headers});
    };
    const disconnected=()=>finish(new Error('Synthetic private HTTP disconnected before response.'));
    function finish(error,result){
      clearTimeout(timer);socket.off('data',onData);socket.off('error',disconnected);socket.off('close',disconnected);
      if(error)reject(error);else resolve(result);
    }
    socket.on('data',onData);socket.once('error',disconnected);socket.once('close',disconnected);
    const host=new URL(frontendOrigin).host;
    socket.write(method+' '+path+' HTTP/1.1\r\nHost: '+host+'\r\nConnection: '+(close?'close':'keep-alive')+'\r\n'+
      (authorization?'Authorization: '+authorization+'\r\n':'')+(origin?'Origin: '+origin+'\r\n':'')+
      (body===undefined?'':'Content-Type: application/json\r\nContent-Length: '+Buffer.byteLength(body)+'\r\n')+'\r\n'+(body??''));
  });
}

function refused(port){
  return new Promise(resolve=>{
    const socket=connect({host:'127.0.0.1',port});
    socket.once('error',error=>{socket.destroy();resolve(error.code==='ECONNREFUSED');});
    socket.once('connect',()=>{socket.destroy();resolve(false);});
    socket.setTimeout(1_000,()=>{socket.destroy();resolve(false);});
  });
}

test('one Fastify handler preserves direct HTTP/MCP and parent-bound TLS, drains both and proves both sockets closed', {skip:!active,timeout:30_000},async()=>{
  const key=randomBytes(32);
  const child=spawn(process.execPath,['--input-type=module','-e',source],{stdio:['ignore','ignore','ignore','ipc'],env:{},windowsHide:true});
  const exited=once(child,'exit');
  let transport,privateIdle,privateHeld,stalled;
  const directAgent=new Agent({keepAlive:true,maxSockets:1});
  try{
    const ready=waitMessage(child,'fixture-ready');
    child.send({kind:'fixture-initialize',key:key.toString('hex'),operationId,token});
    const {port,direct,private:privateConfig}=await ready;
    assert.deepEqual(direct,privateConfig,'serverFactory must explicitly preserve existing HTTP timing settings on both');
    assert.equal(direct.timeout,30000);assert.equal(direct.requestTimeout,30000);
    transport=await bindOwnedTransport(child);assert.equal(transport.open(child),true);
    privateIdle=await connectVerifiedOwner({port:transport.port,key},()=>true);
    const normal=await directRequest(port,'/api/v1/fixture-context',{agent:directAgent});
    assert.equal(normal.status,200);assert.deepEqual(normal.body,{writes:0});
    assert.deepEqual((await secureRequest(privateIdle,'/api/v1/fixture-context')).body,normal.body);
    assert.deepEqual(await mcpRead(port),{ok:true,payload:{writes:0}});
    assert.equal((await directRequest(port,'/api/v1/fixture-context',{authorization:null})).status,401);
    assert.equal((await secureRequest(privateIdle,'/api/v1/fixture-context',{authorization:'Basic invalid'})).status,401);
    assert.equal((await secureRequest(privateIdle,'/api/v1/fixture-context',{origin:'https://foreign.invalid'})).status,403);
    const directHold=waitMessage(child,'fixture-held-direct');
    const directWrite=directRequest(port,'/api/v1/budgets/active',{method:'POST',body:'{}'});
    await directHold;
    privateHeld=await connectVerifiedOwner({port:transport.port,key},()=>true);
    const privateHold=waitMessage(child,'fixture-held-private');
    const privateWrite=secureRequest(privateHeld,'/api/v1/import/commit',{method:'POST',body:'{}',close:true});
    await privateHold;
    // A transferred TLS connection which has not authenticated or sent HTTP.
    const accepted=waitMessage(child,'fixture-socket-accepted');
    stalled=connect({host:'127.0.0.1',port:transport.port});
    await once(stalled,'connect');await accepted;

    await transport.pause();
    const draining=waitMessage(child,'fixture-draining');
    const drained=waitMessage(child,'backup-drained');
    child.send({kind:'fixture-drain'});
    await draining;
    let drainFinished=false;void drained.then(()=>{drainFinished=true;});
    assert.equal((await directRequest(port,'/api/v1/fixture-context',{agent:directAgent})).status,503);
    assert.deepEqual(await mcpRead(port),{ok:false});
    assert.equal((await secureRequest(privateIdle,'/api/v1/import/commit',{method:'POST',body:'{}'})).status,503);
    assert.equal(drainFinished,false);
    child.send({kind:'fixture-release-direct'});
    assert.equal((await directWrite).status,200);
    assert.equal(drainFinished,false,'private write is still held');
    child.send({kind:'fixture-release-private'});
    assert.equal((await privateWrite).status,200);
    assert.deepEqual(await drained,{version:1,kind:'backup-drained',operationId});
    let parentSettled=false;
    const parentClosed=transport.close().then(()=>{parentSettled=true;});
    // Parent listener close can wait for already transferred connections.
    // Begin retirement now; positive completion is verified with child close.
    for(let i=0;i<50&&!(await refused(transport.port));i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(await refused(transport.port),true);
    assert.equal(parentSettled,false,'listener refusal is not completion while transferred connections remain');
    assert.equal(await refused(port),false,'closing parent endpoint is not proof direct API stopped');
    const evidence=waitMessage(child,'fixture-closed-evidence');
    const closed=waitMessage(child,'backup-closed');
    child.send({kind:'fixture-close'});
    assert.deepEqual(await evidence,{kind:'fixture-closed-evidence',direct:0,raw:0,secure:0,appClosed:true,writes:2});
    assert.deepEqual(await closed,{version:1,kind:'backup-closed',operationId});
    assert.deepEqual(await exited,[0,null]);
    await parentClosed;
    assert.equal(await refused(port),true);
    assert.deepEqual(await mcpRead(port),{ok:false});
    assert.equal(await refused(transport.port),true);
  }finally{
    directAgent.destroy();privateIdle?.destroy();privateHeld?.destroy();stalled?.destroy();
    const retiring=transport?.close();
    if(child.connected){
      child.send({kind:'fixture-cleanup'});
      // Only dispose this disconnected synthetic child after proof failed;
      // cleanup is never treated as a successful lifecycle.
      let timer;
      try{await Promise.race([exited,new Promise(resolve=>{timer=setTimeout(resolve,3000);})]);}
      finally{clearTimeout(timer);}
      if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
    }
    await exited;await retiring;
  }
});
