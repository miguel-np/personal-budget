import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer as createTcpServer, connect } from 'node:net';
import { createServer as createHttpsServer } from 'node:https';
import { request } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bindOwnedTransport, ownerServerTlsOptions } from './maintenance-owner-transport.mjs';

const supported = process.platform === 'linux';
const token = 'a'.repeat(64);
const auth = 'Basic ' + Buffer.from('budget:' + token).toString('base64');
const secretBody = 'synthetic-financial-body-never-for-foreign';
const statusPath = '/api/v1/backups/maintenance-status';
const trustedModule = new URL('./maintenance-owner-transport.mjs', import.meta.url).href;
const boundaryModule = new URL('../services/api/src/request-boundary.ts', import.meta.url).href;
const operationId = randomUUID();
const status = { operationId, phase: 'archiving', archive: 'unknown', runtime: 'unknown' };

function waitMessage(child, predicate, timeout = 8_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Synthetic IPC message unavailable.')), timeout);
    function finish(error, message) {
      clearTimeout(timer);
      child.off('message', receive);
      child.off('exit', exited);
      if (error) reject(error); else resolve(message);
    }
    function receive(message) { if (predicate(message)) finish(null, message); }
    function exited() { finish(new Error('Synthetic owner exited.')); }
    child.on('message', receive);
    child.once('exit', exited);
  });
}

async function ephemeralPort() {
  const server = createTcpServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function staticFixture() {
  const root = await mkdtemp(join(tmpdir(), 'pb-owned-frontend-'));
  await mkdir(join(root, 'dist'));
  await writeFile(join(root, 'dist', 'index.html'), '<!doctype html><title>Synthetic frontend</title><h1>Local synthetic frontend</h1>');
  return root;
}

async function ownerFixture(frontendPort) {
  const key = randomBytes(32);
  const bootId = randomUUID();
  const script = `
    import {createServer} from 'node:https';
    import {ownerServerTlsOptions,acceptOwnedSocket} from ${JSON.stringify(trustedModule)};
    import {validateRequestBoundary} from ${JSON.stringify(boundaryModule)};
    let server,held;
    process.on('disconnect',()=>process.exit(0));
    process.on('message',(message,socket)=>{
      if(message.kind==='fixture-init'&&!server){
        const origin='http://127.0.0.1:'+message.frontendPort;
        server=createServer(ownerServerTlsOptions(Buffer.from(message.key,'hex')),(req,res)=>{
          const boundary=validateRequestBoundary({method:req.method,headers:req.headers,rawHeaders:req.rawHeaders,
            allowedOrigins:[origin],apiPort:message.frontendPort,environment:'production'});
          let body='';req.on('data',chunk=>{body+=chunk;});
          req.on('end',()=>{
            process.send({kind:'observed',path:req.url,auth:req.headers.authorization===${JSON.stringify(auth)},
              bodyMatched:body===${JSON.stringify(secretBody)},host:req.headers.host,allowed:boundary.allowed,
              reused:req.socket.isSessionReused()});
            if(!boundary.allowed){res.writeHead(400);res.end();return;}
            if(req.url==='/api/v1/held'){held=res;return;}
            res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'"});
            res.end(JSON.stringify({data:'synthetic-ok'}));
          });
        });
        process.send({kind:'ready'});
      }else if(message.kind==='fixture-release') {held?.end('synthetic-complete');held=undefined;}
      else if(server)acceptOwnedSocket(server,message,socket);
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {}, windowsHide: true });
  const exited = once(child, 'exit');
  let transport;
  const observed = [];
  child.on('message', message => { if (message.kind === 'observed') observed.push(message); });
  try {
    const ready = waitMessage(child, message => message.kind === 'ready');
    child.send({ kind: 'fixture-init', key: key.toString('hex'), frontendPort });
    await ready;
    transport = await bindOwnedTransport(child);
    assert.equal(transport.open(child), true);
    return {
      child, observed, capability: { bootId, port: transport.port, key },
      async dispose() { await transport.close(); if (child.connected) child.disconnect(); await exited; },
    };
  } catch (error) { await transport?.close(); if (child.connected) child.disconnect(); await exited; throw error; }
}

function call(port, path, { method = 'GET', headers = {}, body, authorized = true } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: {
      Host: '127.0.0.1:' + port, ...(authorized ? { Authorization: auth } : {}), ...headers,
    } }, res => {
      let result = '';
      res.on('data', chunk => { result += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: result }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function startFixture(assertOwner) {
  const { startOwnedFrontend } = await import('./maintenance-owned-frontend.mjs');
  const root = await staticFixture();
  const port = await ephemeralPort();
  let owner, frontend;
  let published = null;
  try {
    owner = await ownerFixture(port);
    frontend = await startOwnedFrontend({
      webRoot: root, frontendPort: port, magicDnsOrigin: undefined, localAccessToken: token,
      allowedOrigins: ['http://127.0.0.1:' + port], owner: owner.capability,
      readStatus: () => published, assertOwner,
    });
    return {
      root, port, owner, frontend, setStatus(value) { published = value; },
      async close() { await frontend.close(); await owner.dispose(); await rm(root, { recursive: true, force: true }); },
    };
  } catch (error) { await frontend?.close(); await owner?.dispose(); await rm(root, { recursive: true, force: true }); throw error; }
}

test('actual owned Vite preserves static authentication and forwards HTTP through the exact verified owner only', { skip: !supported, timeout: 20_000 }, async () => {
  const f = await startFixture();
  try {
    assert.equal((await call(f.port, '/', { authorized: false })).status, 401);
    const page = await call(f.port, '/');
    assert.equal(page.status, 200);
    assert.match(page.body, /Local synthetic frontend/u);
    assert.match(page.headers['content-security-policy'], /default-src 'self'/u);
    assert.equal((await call(f.port, '/api/v1/fixture', { authorized: false })).status, 401);
    assert.equal((await call(f.port, '/api/v1/fixture', { headers: { Origin: 'https://foreign.invalid' } })).status, 403);
    const response = await call(f.port, '/api/v1/fixture', { method: 'POST', headers: { Origin: 'http://127.0.0.1:' + f.port, 'Content-Type': 'text/plain' }, body: secretBody });
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.body), { data: 'synthetic-ok' });
    assert.equal(f.owner.observed.length, 1);
    assert.deepEqual(f.owner.observed[0], { kind: 'observed', path: '/api/v1/fixture', auth: true, bodyMatched: true, host: '127.0.0.1:' + f.port, allowed: true, reused: false });
    assert.equal((await call(f.port, '/ready')).status, 200);
    assert.equal(f.owner.observed.length, 2);
    assert.equal(f.owner.observed[1].reused, false);
  } finally { await f.close(); }
});

test('a foreign listener rebound to the former private port cannot see HTTP authorization or body', { skip: !supported, timeout: 25_000 }, async () => {
  const f = await startFixture();
  let foreign;
  let inspected = Buffer.alloc(0);
  let connections = 0;
  try {
    const privatePort = f.owner.capability.port;
    await f.owner.dispose();
    foreign = createTcpServer(socket => {
      connections++;
      socket.on('data', chunk => { inspected = Buffer.concat([inspected, chunk]); socket.destroy(); });
    });
    foreign.listen(privatePort, '127.0.0.1', { exclusive: true });
    await once(foreign, 'listening');
    const result = await call(f.port, '/api/v1/fixture', { method: 'POST', body: secretBody });
    assert.equal(result.status, 503);
    assert.equal(connections, 1);
    assert.ok(inspected.length > 0, 'only a TLS handshake reached the foreign endpoint');
    for (const marker of [auth, token, secretBody, 'POST /api/v1', 'Authorization:']) assert.equal(inspected.includes(marker), false);
    await f.frontend.pause();
    const before = connections;
    assert.equal((await call(f.port, '/%61pi/v1/fixture', { method: 'POST', body: secretBody })).status, 503);
    assert.equal(connections, before);
  } finally {
    await f.frontend.close();
    if (foreign) await new Promise(resolve => foreign.close(resolve));
    await rm(f.root, { recursive: true, force: true });
  }
});

test('pause blocks new dynamic traffic while a previously admitted HTTP response drains', { skip: !supported, timeout: 20_000 }, async () => {
  const f = await startFixture();
  try {
    const seen = waitMessage(f.owner.child, message => message.kind === 'observed' && message.path === '/api/v1/held');
    const held = call(f.port, '/api/v1/held');
    await seen;
    assert.equal(f.frontend.inFlightCount, 1);
    let settled = false;
    const paused = f.frontend.pause().then(result => { settled = true; return result; });
    f.setStatus(status);
    const reply = await call(f.port, statusPath);
    assert.deepEqual(JSON.parse(reply.body), { data: status });
    assert.equal(settled, false);
    for (const path of ['/api/v1/fixture', '/api', '/api/', '/%61pi/v1/fixture', '//api/v1/fixture', '/api/%2e%2e/ready', '/health?probe=1', '/ready%2f', statusPath + '?extra=1']) {
      assert.equal((await call(f.port, path, { method: 'POST', body: secretBody })).status, 503, path);
    }
    assert.equal(f.owner.observed.length, 1);
    f.owner.child.send({ kind: 'fixture-release' });
    assert.equal((await held).body, 'synthetic-complete');
    assert.equal(await paused, true);
    assert.equal(f.frontend.inFlightCount, 0);
    assert.equal((await call(f.port, statusPath, { authorized: false })).status, 401);
    assert.equal((await call(f.port, '/')).status, 200);
  } finally {
    f.owner.child.send({ kind: 'fixture-release' });
    await f.close();
  }
});

test('foreign TLS listener with another PSK cannot authenticate or receive application bytes', { skip: !supported, timeout: 20_000 }, async () => {
  const f = await startFixture();
  let foreign, accepted = 0;
  try {
    const privatePort = f.owner.capability.port;
    await f.owner.dispose();
    foreign = createHttpsServer(ownerServerTlsOptions(randomBytes(32)), (req, res) => {
      accepted++; req.resume(); res.end('foreign');
    });
    foreign.listen(privatePort, '127.0.0.1', { exclusive: true });
    await once(foreign, 'listening');
    assert.equal((await call(f.port, '/api/v1/fixture', { method: 'POST', body: secretBody })).status, 503);
    assert.equal(accepted, 0);
  } finally {
    await f.frontend.close();
    if (foreign) await new Promise(resolve => foreign.close(resolve));
    await rm(f.root, { recursive: true, force: true });
  }
});

test('first application write rechecks admission on a real already-verified TLS socket', { skip: !supported, timeout: 15_000 }, async () => {
  const { connectVerifiedOwner } = await import('./maintenance-owner-transport.mjs');
  const { guardFirstOwnerWrite } = await import('./maintenance-frontend-http.mjs');
  const owner = await ownerFixture(await ephemeralPort());
  let permitted = true;
  try {
    const peer = await connectVerifiedOwner(owner.capability, () => permitted);
    guardFirstOwnerWrite(peer, () => permitted);
    peer.write(Buffer.alloc(0));
    permitted = false;
    const closed = new Promise(resolve => peer.once('close', resolve));
    peer.write('POST /api/v1/fixture HTTP/1.1\r\nHost: localhost\r\nAuthorization: ' + auth +
      '\r\nContent-Length: ' + secretBody.length + '\r\n\r\n' + secretBody);
    await closed;
    assert.deepEqual(owner.observed, []);
  } finally { await owner.dispose(); }
});

async function rawRequest(port, wire) {
  const socket = connect({ host: '127.0.0.1', port });
  await once(socket, 'connect');
  socket.write(wire);
  let result = '';
  for await (const chunk of socket) result += chunk;
  return result;
}

test('active and paused upgrades, CONNECT and Expect cannot bypass the actual Vite gateway', { skip: !supported, timeout: 15_000 }, async () => {
  const f = await startFixture();
  try {
    const headers = '\r\nHost: 127.0.0.1:' + f.port + '\r\nAuthorization: ' + auth + '\r\n\r\n';
    for (const phase of ['open', 'paused']) {
      if (phase === 'paused') await f.frontend.pause();
      for (const line of ['GET /api/v1/fixture HTTP/1.1\r\nConnection: Upgrade\r\nUpgrade: websocket',
        'CONNECT localhost:1234 HTTP/1.1']) assert.match(await rawRequest(f.port, line + headers), /HTTP\/1\.1 503/u);
      const expectResponse = await rawRequest(f.port, 'POST /api/v1/fixture HTTP/1.1\r\nExpect: 100-continue\r\nContent-Length: 3' + headers);
      assert.match(expectResponse, phase === 'open' ? /HTTP\/1\.1 400/u : /HTTP\/1\.1 503/u);
      assert.doesNotMatch(expectResponse, /100 Continue/u);
    }
    assert.equal(f.owner.observed.length, 0);
  } finally { await f.close(); }
});

test('a drained frontend only resumes a fresh boot and key with a verified handshake', { skip: !supported, timeout: 20_000 }, async () => {
  const f = await startFixture();
  let next;
  try {
    assert.equal(await f.frontend.resume(f.owner.capability.bootId, f.owner.capability), false);
    assert.equal(await f.frontend.pause(), true);
    assert.equal(await f.frontend.resume(f.owner.capability.bootId, f.owner.capability), false);
    next = await ownerFixture(f.port);
    assert.equal(await f.frontend.resume(randomUUID(), next.capability), false);
    assert.equal(await f.frontend.resume(f.owner.capability.bootId, next.capability), true);
    assert.equal(f.frontend.bootId, next.capability.bootId);
    assert.equal((await call(f.port, '/api/v1/fixture', { method: 'POST', body: secretBody })).status, 200);
    assert.equal(f.owner.observed.length, 0);
    assert.equal(next.observed.length, 1);
    assert.equal(next.observed[0].bodyMatched, true);
    assert.equal(next.observed[0].auth, true);
    assert.equal(await f.frontend.pause(), true);
    assert.equal(await f.frontend.resume(next.capability.bootId, { ...f.owner.capability, bootId: randomUUID(), key: randomBytes(32) }), false);
    assert.equal(f.frontend.forwarding, false);
    assert.equal((await call(f.port, '/api/v1/fixture')).status, 503);
  } finally { await f.close(); await next?.dispose(); }
});

test('browser disconnect completes only the forwarding lease, not an API mutation acknowledgement', { skip: !supported, timeout: 15_000 }, async () => {
  const f = await startFixture();
  let client;
  try {
    const observed = waitMessage(f.owner.child, message => message.kind === 'observed' && message.path === '/api/v1/held');
    client = request({ host: '127.0.0.1', port: f.port, path: '/api/v1/held', headers: { Authorization: auth } });
    client.on('error', () => undefined);
    client.end();
    await observed;
    assert.equal(f.frontend.inFlightCount, 1);
    const paused = f.frontend.pause();
    client.destroy();
    assert.equal(await paused, true);
    assert.equal(f.frontend.inFlightCount, 0);
    assert.equal((await call(f.port, '/ready')).status, 503);
  } finally { client?.destroy(); f.owner.child.send({ kind: 'fixture-release' }); await f.close(); }
});

test('actual inherited frontend child gates pause, status, rotation and malformed generation', { skip: !supported }, async () => {
  const port = await ephemeralPort();
  const root = await staticFixture();
  const first = await ownerFixture(port);
  const second = await ownerFixture(port);
  const ipcModule = new URL('./maintenance-frontend-ipc.mjs', import.meta.url).href;
  const frontendModule = new URL('./maintenance-owned-frontend.mjs', import.meta.url).href;
  const script = `import {serveOwnedFrontendChild} from ${JSON.stringify(ipcModule)};
    import {startOwnedFrontend} from ${JSON.stringify(frontendModule)};
    serveOwnedFrontendChild(options=>startOwnedFrontend({...options,webRoot:${JSON.stringify(root)}}),${port});`;
  const child = spawn(process.execPath, ['--input-type=module','-e',script], {stdio:['ignore','ignore','ignore','ipc'],env:{}});
  const exit = once(child,'exit');
  const frontendBootId = randomUUID();
  const ownerBootId = randomUUID();
  const api = capability => ({...capability,key:capability.key.toString('hex')});
  const send = async (message, kind) => {
    const reply = waitMessage(child, value=>value.kind===kind);
    child.send({version:1,frontendBootId,...message});
    return reply;
  };
  try {
    assert.equal((await send({kind:'owned-frontend-start',ownerBootId,api:api(first.capability),config:{
      frontendPort:port,magicDnsOrigin:null,localAccessToken:token,allowedOrigins:['http://127.0.0.1:'+port],
    }},'owned-frontend-ready')).apiBootId,first.capability.bootId);
    assert.equal((await call(port,'/api/v1/test')).status,200);
    await send({kind:'owned-frontend-pause',apiBootId:first.capability.bootId,operationId},'owned-frontend-paused');
    assert.equal((await call(port,'/api/v1/test')).status,503);
    child.send({version:1,kind:'owned-frontend-status',frontendBootId,apiBootId:first.capability.bootId,status});
    // IPC receipt and HTTP are independent, poll only the parent status read.
    for(let n=0;n<40;n++){
      if(JSON.parse((await call(port,statusPath)).body).data?.operationId===operationId)break;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.deepEqual(JSON.parse((await call(port,statusPath)).body).data,status);
    await send({kind:'owned-frontend-resume',previousApiBootId:first.capability.bootId,operationId,api:api(second.capability)},'owned-frontend-resumed');
    assert.equal((await call(port,'/api/v1/new')).status,200);
    assert.equal(second.observed.at(-1).path,'/api/v1/new');
    await send({kind:'owned-frontend-pause',apiBootId:first.capability.bootId,operationId:randomUUID()},'owned-frontend-failed');
    assert.equal((await exit)[0],1);
    await assert.rejects(call(port,'/api/v1/test'));
  } finally {
    if(child.connected) child.disconnect();
    await exit;
    await first.dispose(); await second.dispose(); await rm(root,{recursive:true,force:true});
  }
});

test('actual inherited frontend child disconnect retires listener without forwarding again', { skip: !supported }, async () => {
  const port=await ephemeralPort();
  const root=await staticFixture();
  const owner=await ownerFixture(port);
  const ipcModule=new URL('./maintenance-frontend-ipc.mjs',import.meta.url).href;
  const frontendModule=new URL('./maintenance-owned-frontend.mjs',import.meta.url).href;
  const script=`import {serveOwnedFrontendChild} from ${JSON.stringify(ipcModule)};
    import {startOwnedFrontend} from ${JSON.stringify(frontendModule)};
    serveOwnedFrontendChild(options=>startOwnedFrontend({...options,webRoot:${JSON.stringify(root)}}),${port});`;
  const child=spawn(process.execPath,['--input-type=module','-e',script],{stdio:['ignore','ignore','ignore','ipc'],env:{}});
  const exit=once(child,'exit');
  try {
    const ready=waitMessage(child,message=>message.kind==='owned-frontend-ready');
    child.send({version:1,kind:'owned-frontend-start',frontendBootId:randomUUID(),ownerBootId:randomUUID(),
      api:{...owner.capability,key:owner.capability.key.toString('hex')},
      config:{frontendPort:port,magicDnsOrigin:null,localAccessToken:token,allowedOrigins:['http://127.0.0.1:'+port]}});
    await ready;
    assert.equal((await call(port,'/api/v1/test')).status,200);
    child.disconnect();
    assert.equal((await exit)[0],0);
    await assert.rejects(call(port,'/api/v1/test'));
    assert.equal(owner.observed.length,1);
  } finally {
    if(child.connected)child.disconnect();
    await exit; await owner.dispose(); await rm(root,{recursive:true,force:true});
  }
});

test('dormant approved frontend refuses entry without inherited IPC',async()=>{
  const moduleUrl=new URL('./maintenance-approved-frontend-child.mjs',import.meta.url).href;
  const child=spawn(process.execPath,['--input-type=module','-e',
    `import {serveApprovedOwnedFrontendChild} from ${JSON.stringify(moduleUrl)};
    try {await serveApprovedOwnedFrontendChild(); process.exitCode=2;}
    catch (error) {if(error.message!=='Approved frontend owner could not be verified.') process.exitCode=3;}`],
  {stdio:'ignore',env:{}});
  assert.equal((await once(child,'exit'))[0],0);
});


test('approved assertion receives exact stable private port before and after peer proof and rejects a different port before dialing', { skip: !supported }, async () => {
  const proofs=[];
  let approvedPort;
  const f=await startFixture(async port=>{
    assert.equal(Number.isSafeInteger(port),true);
    approvedPort??=port;
    proofs.push(port);
    if(port!==approvedPort)throw new Error('Synthetic marker mismatch.');
  });
  const foreign=createTcpServer();
  let connections=0;
  foreign.on('connection',socket=>{connections++;socket.destroy();});
  foreign.listen(0,'127.0.0.1');
  await once(foreign,'listening');
  try {
    assert.deepEqual(proofs,[f.owner.capability.port,f.owner.capability.port]);
    assert.equal(await f.frontend.pause(),true);
    assert.equal(await f.frontend.resume(f.owner.capability.bootId,{bootId:randomUUID(),port:foreign.address().port,key:randomBytes(32)}),false);
    assert.equal(connections,0);
    assert.equal(proofs.at(-1),foreign.address().port);
    assert.equal(f.frontend.forwarding,false);
  }finally{await new Promise(resolve=>foreign.close(resolve));await f.close();}
});
