import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import test from 'node:test';
import { validateRequestBoundary } from '../services/api/src/request-boundary.ts';
import { acceptsLocalCredential, localAccessChallenge } from '../packages/app-config/src/local-access.ts';

const statusPath='/api/v1/backups/maintenance-status';
const operationId='c0d3d5c1-c734-41aa-b098-0f76e3888c01';
const token='a'.repeat(64), auth='Basic '+Buffer.from('budget:'+token).toString('base64');
const state={operationId,phase:'archiving',archive:'unknown',runtime:'unknown'};
const allowed=new Set(['/api/v1/budgets/active','/api/v1/transactions/delete/commit','/api/v1/documents','/api/v1/import/commit','/ready','/health']);

async function fixture() {
  const { createMaintenanceRequestGate }=await import('./maintenance-request-gate.mjs');
  let paused=true, published=state, forwarded=0;
  let gate;
  const respond=(req,res)=>{
    const result=gate.inspect(req);
    if(result.kind==='forward'){forwarded++;res.end('synthetic-forward');return;}
    res.writeHead(result.statusCode,result.headers);
    res.end(JSON.stringify(result.body));
  };
  const server=createServer(respond);
  server.on('checkContinue',respond);
  server.on('upgrade',(req,socket)=>{
    const result=gate.inspect(req);
    if(result.kind==='forward')forwarded++;
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
  });
  server.on('connect',(req,socket)=>{
    const result=gate.inspect(req);
    if(result.kind==='forward')forwarded++;
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port, origin='http://127.0.0.1:'+port;
  gate=createMaintenanceRequestGate({
    validateBoundary:validateRequestBoundary,
    acceptsCredential:acceptsLocalCredential(token),
    challenge:localAccessChallenge,
    allowedOrigins:[origin], frontendPort:port,
    mayForward:()=>!paused,
    readStatus:()=>published,
    allowedForwardRoute:(_method,path)=>allowed.has(path),
  });
  const call=(path,options={})=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path,method:options.method??'GET',headers:{
      Host:'127.0.0.1:'+port,...(options.noAuth?{}:{Authorization:auth}),...options.headers,
    }},res=>{
      let body='';res.on('data',chunk=>{body+=chunk;});res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}));
    });
    req.on('error',reject);req.end(options.body);
  });
  return {call,port,origin,forwarded:()=>forwarded,setPaused:value=>{paused=value;},setStatus:value=>{published=value;},close:()=>new Promise(resolve=>server.close(resolve))};
}

test('same-origin authenticated exact GET returns only bounded status and no-store security headers',async()=>{
  const f=await fixture();
  try{
    const reply=await f.call(statusPath,{headers:{Origin:f.origin,'Sec-Fetch-Site':'same-origin'}});
    assert.equal(reply.status,200);
    assert.deepEqual(JSON.parse(reply.body),{data:state});
    assert.equal(reply.headers['cache-control'],'no-store');
    assert.equal(reply.headers['x-content-type-options'],'nosniff');
    assert.match(reply.headers['content-security-policy'],/default-src 'none'/u);
    assert.equal(reply.headers['access-control-allow-origin'],undefined);
    assert.equal(f.forwarded(),0);
    f.setStatus(null);
    const idle=await f.call(statusPath);
    assert.deepEqual(JSON.parse(idle.body),{data:null});
    f.setStatus({...state,path:'/private/backup',secret:'must-not-expose'});
    const malformed=await f.call(statusPath);
    assert.equal(malformed.status,503);
    assert.doesNotMatch(malformed.body,/private|must-not-expose/u);
    f.setStatus({...state,phase:'complete',runtime:'available'});
    assert.equal((await f.call(statusPath)).status,503,'no optimistic complete without verified archive');
  }finally{await f.close();}
});

test('same existing auth and request origin/host boundary protect paused status and routing',async()=>{
  const f=await fixture();
  try{
    const unauth=await f.call(statusPath,{noAuth:true});
    assert.equal(unauth.status,401);assert.equal(unauth.headers['www-authenticate'],localAccessChallenge);
    assert.equal((await f.call(statusPath,{headers:{Authorization:'Bearer '+token}})).status,200);
    assert.equal((await f.call(statusPath,{headers:{Authorization:'Basic invalid'}})).status,401);
    assert.equal((await f.call(statusPath,{headers:{Authorization:[auth,auth]}})).status,400);
    assert.equal((await f.call(statusPath,{headers:{Origin:'https://foreign.invalid'}})).status,403);
    assert.equal((await f.call(statusPath,{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
    assert.equal((await f.call(statusPath,{headers:{Referer:'https://foreign.invalid/'}})).status,403);
    assert.equal((await f.call(statusPath,{headers:{Host:'foreign.invalid'}})).status,400);
    assert.equal(f.forwarded(),0);
  }finally{await f.close();}
});

test('paused dynamic gate blocks every normal/encoded/alias route, all methods and payload before forwarding',async()=>{
  const f=await fixture();
  try{
    for(const path of [...allowed,'/api','/api/','/%61pi/v1/budgets/active','//api/v1/budgets/active','/api/%2e%2e/ready','/health?probe=1','/ready%2f','/api/v1/backups/maintenance-status?extra=1',statusPath+'/']) {
      const result=await f.call(path,{method:'POST',headers:{Origin:f.origin,'Content-Type':'text/plain'},body:'synthetic-financial-body'});
      assert.equal(result.status,503,path);
      assert.equal(Object.hasOwn(result.headers,'retry-after'),false);
      assert.doesNotMatch(result.body,/operationId/u);
    }
    const body=await f.call(statusPath,{headers:{'Content-Length':'3'},body:'abc'});
    assert.equal(body.status,400);
    assert.equal((await f.call(statusPath,{headers:{'Transfer-Encoding':'chunked'},body:'abc'})).status,400);
    const wrongMethod=await f.call(statusPath,{method:'POST',headers:{Origin:f.origin}});
    assert.equal(wrongMethod.status,503);
    assert.equal(f.forwarded(),0);
    f.setPaused(false);
    assert.equal((await f.call('/ready')).status,200);
    assert.equal(f.forwarded(),1);
    assert.equal((await f.call(statusPath+'?extra=1')).status,404);
    assert.equal((await f.call('/%61pi/v1/budgets/active')).status,404);
    assert.equal(f.forwarded(),1);
  }finally{await f.close();}
});

test('upgrade and CONNECT cannot escape paused or active dynamic gate', {timeout:10_000},async()=>{
  const f=await fixture();
  try{
    for(const paused of [true,false]){
      f.setPaused(paused);
      for(const line of ['GET /api/v1/budgets/active HTTP/1.1\r\nConnection: Upgrade\r\nUpgrade: websocket','CONNECT localhost:1234 HTTP/1.1']){
        const socket=connect({host:'127.0.0.1',port:f.port});
        await once(socket,'connect');
        socket.write(line+'\r\nHost: 127.0.0.1:'+f.port+'\r\nAuthorization: '+auth+'\r\n\r\n');
        let data='';for await(const chunk of socket)data+=chunk.toString();
        assert.match(data,/HTTP\/1\.1 503/u);
      }
    }
    assert.equal(f.forwarded(),0);
  }finally{await f.close();}
});

test('an externally reachable configured origin cannot omit the existing local credential',async()=>{
  const { createMaintenanceRequestGate }=await import('./maintenance-request-gate.mjs');
  const options={validateBoundary:validateRequestBoundary,allowedOrigins:['https://example.invalid'],frontendPort:4173,mayForward:()=>false,readStatus:()=>null,allowedForwardRoute:()=>false};
  assert.throws(()=>createMaintenanceRequestGate(options),/Maintenance request boundary unavailable/u);
  assert.throws(()=>createMaintenanceRequestGate({...options,acceptsCredential:acceptsLocalCredential(token)}),/Maintenance request boundary unavailable/u);
  assert.throws(()=>createMaintenanceRequestGate({...options,allowedOrigins:['ftp://127.0.0.1']}),/Maintenance request boundary unavailable/u);
});

test('restore status is a strict separate projection and cannot claim completion without all evidence',async()=>{
  const f=await fixture();
  try{
    const base={kind:'restore-full',operationId,runtime:'unknown'};
    const phases=[
      ['locking','not-started','not-started'],['pausing','not-started','not-started'],['draining','not-started','not-started'],['stopping','not-started','not-started'],
      ['safety-archiving','unknown','not-started'],['verifying-source','verified','not-started'],['installing','verified','unknown'],
      ['restarting','verified','installed_verified'],['resuming','verified','installed_verified'],
      ['failed','not-started','not-started'],['failed','unknown','not-started'],['failed','verified','unknown'],['failed','verified','installed_verified'],
    ];
    for(const [phase,safetyArchive,restoredData] of phases){
      const state={...base,phase,safetyArchive,restoredData};f.setStatus(state);
      const reply=await f.call(statusPath);assert.equal(reply.status,200);assert.deepEqual(JSON.parse(reply.body),{data:state});
    }
    const complete={...base,phase:'complete',safetyArchive:'verified',restoredData:'installed_verified',runtime:'selection_required'};
    for(const state of [complete,{...complete,runtime:'available'}]){f.setStatus(state);const reply=await f.call(statusPath);assert.equal(reply.status,200);assert.deepEqual(JSON.parse(reply.body),{data:state});}
    for(const state of [{...complete,safetyArchive:'unknown'},{...complete,restoredData:'unknown'},{...complete,runtime:'unknown'},
      {...complete,phase:'installing'},{...complete,phase:'failed',runtime:'unknown',safetyArchive:'unknown'},
      {...complete,kind:'backup'},{...complete,archive:'verified'},{...complete,unexpected:'private'}]){
      f.setStatus(state);const reply=await f.call(statusPath);assert.equal(reply.status,503);assert.doesNotMatch(reply.body,/private|operationId/u);
    }
    assert.equal(f.forwarded(),0);
  }finally{await f.close();}
});
