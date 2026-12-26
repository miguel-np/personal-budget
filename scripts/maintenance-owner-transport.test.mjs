import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, connect } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const supported = process.platform === 'linux';
const moduleURL = pathToFileURL(resolve(import.meta.dirname, 'maintenance-owner-transport.mjs')).href;
const syntheticAuthorization = 'Bearer synthetic-owner-bound-credential';
const syntheticBody = 'synthetic-financial-body-never-for-foreign';
const bounded = () => AbortSignal.timeout(8_000);
const requestBytes = 'POST /api/v1/fixture HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nAuthorization: ' +
  syntheticAuthorization + '\r\nContent-Length: ' + Buffer.byteLength(syntheticBody) + '\r\n\r\n' + syntheticBody;

async function startFixture(key) {
  const script = `
    import {createServer} from 'node:https';
    import {ownerServerTlsOptions, acceptOwnedSocket} from ${JSON.stringify(moduleURL)};
    let server;
    const sockets = new Set();
    process.on('disconnect',()=>process.exit(0));
    process.on('message',(message,socket)=>{
      if(message.kind==='fixture-initialize' && !server){
        server=createServer(ownerServerTlsOptions(Buffer.from(message.key,'hex')),(req,res)=>{
          let body='';req.on('data',chunk=>{body+=chunk;});
          req.on('end',()=>{process.send({kind:'observed',authenticated:req.headers.authorization===${JSON.stringify(syntheticAuthorization)},bodyMatched:body===${JSON.stringify(syntheticBody)}});res.end('synthetic-ok');});
        });
        server.on('secureConnection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
        process.send({kind:'ready'});
      }else if(message.kind==='fixture-close'){
        if(sockets.size) return process.send({kind:'not-drained'});
        process.send({kind:'closed'},()=>process.disconnect());
      }else if(server) acceptOwnedSocket(server,message,socket);
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {}, windowsHide: true,
  });
  const exited = once(child, 'exit');
  try {
    const ready = once(child, 'message', { signal: bounded() });
    child.send({ kind: 'fixture-initialize', key: key.toString('hex') });
    assert.deepEqual((await ready)[0], { kind: 'ready' });
    return { child, exited, async dispose() { if (child.connected) child.disconnect(); await exited; } };
  } catch (error) {
    if (child.connected) child.disconnect();
    await exited;
    throw error;
  }
}

async function refused(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('error', error => { socket.destroy(); resolve(error.code === 'ECONNREFUSED'); });
    socket.once('connect', () => { socket.destroy(); resolve(false); });
    socket.setTimeout(1_000, () => { socket.destroy(); resolve(false); });
  });
}

async function closeServer(server) {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

test('parent-bound inherited owner receives the real authenticated HTTP request only over pinned encrypted channel', { skip: !supported, timeout: 15_000 }, async () => {
  const { bindOwnedTransport, connectVerifiedOwner } = await import('./maintenance-owner-transport.mjs');
  const key = randomBytes(32);
  const fixture = await startFixture(key);
  let transport;
  try {
    transport = await bindOwnedTransport(fixture.child);
    assert.equal(transport.open({}), false);
    assert.equal(transport.open(fixture.child), true);
    const socket = await connectVerifiedOwner({ port: transport.port, key }, () => true);
    const authorized = socket.authorized;
    const peerCertificate = socket.getPeerCertificate();
    assert.equal(socket.getProtocol(), 'TLSv1.2');
    assert.equal(socket.getCipher().standardName, 'TLS_DHE_PSK_WITH_AES_256_GCM_SHA384');
    const observed = once(fixture.child, 'message', { signal: bounded() });
    socket.write(requestBytes);
    let response = '';
    for await (const chunk of socket) response += chunk.toString();
    assert.match(response, /HTTP\/1\.1 200 OK/u);
    assert.match(response, /synthetic-ok/u);
    assert.deepEqual((await observed)[0], { kind: 'observed', authenticated: true, bodyMatched: true });
    transport.pause();
    assert.equal(transport.open(fixture.child), false);
    await transport.close();
    assert.equal(await refused(transport.port), true);
    const closed = once(fixture.child, 'message', { signal: bounded() });
    fixture.child.send({ kind: 'fixture-close' });
    assert.deepEqual((await closed)[0], { kind: 'closed' });
    assert.deepEqual(await fixture.exited, [0, null]);
    assert.equal(authorized, true);
    assert.deepEqual(peerCertificate, {});
  } finally { await transport?.close(); await fixture.dispose(); }
});

test('wrong boot capability cannot reach owned HTTPS handlers', { skip: !supported, timeout: 15_000 }, async () => {
  const { bindOwnedTransport, connectVerifiedOwner } = await import('./maintenance-owner-transport.mjs');
  const fixture = await startFixture(randomBytes(32));
  const observed = [];
  fixture.child.on('message', message => observed.push(message));
  let transport;
  try {
    transport = await bindOwnedTransport(fixture.child);
    transport.open(fixture.child);
    await assert.rejects(connectVerifiedOwner({ port: transport.port, key: randomBytes(32) }, () => true), /Owned maintenance channel unavailable/u);
    assert.deepEqual(observed, []);
  } finally { await transport?.close(); await fixture.dispose(); }
});

test('unexpected owner exit and foreign rebind cannot receive Authorization, body or HTTP request bytes', { skip: !supported, timeout: 15_000 }, async () => {
  const { bindOwnedTransport, connectVerifiedOwner, ownerServerTlsOptions } = await import('./maintenance-owner-transport.mjs');
  const key = randomBytes(32);
  const fixture = await startFixture(key);
  let transport;
  let foreign;
  let connects = 0;
  let captured = Buffer.alloc(0);
  try {
    transport = await bindOwnedTransport(fixture.child);
    transport.open(fixture.child);
    fixture.child.disconnect(); // synthetic owned child only
    assert.deepEqual(await fixture.exited, [0, null]);
    assert.equal(transport.open(fixture.child), false);
    await transport.close();
    foreign = createServer(socket => {
      connects++;
      socket.on('data', chunk => { captured = Buffer.concat([captured, chunk]); socket.end('foreign-plaintext'); });
    });
    foreign.listen(transport.port, '127.0.0.1');
    await once(foreign, 'listening', { signal: bounded() });
    await assert.rejects(connectVerifiedOwner({ port: transport.port, key }, () => false), /Owned maintenance channel unavailable/u);
    assert.equal(connects, 0, 'paused gate may not connect at all');
    await assert.rejects(connectVerifiedOwner({ port: transport.port, key }, () => true), /Owned maintenance channel unavailable/u);
    assert.equal(connects, 1, 'stale gate attempted one handshake, not a plaintext request');
    assert(captured.length > 0);
    for (const value of ['Authorization', syntheticAuthorization, syntheticBody, 'POST /api']) {
      assert.equal(captured.includes(value), false);
    }
    assert.equal(await refused(transport.port), false, 'foreign listener is not proof of refusal');
    await closeServer(foreign);
    let impostorSecure = 0, impostorBytes = 0;
    foreign = createTlsServer(ownerServerTlsOptions(randomBytes(32)), socket => {
      impostorSecure++; socket.on('data', chunk => { impostorBytes += chunk.length; });
    });
    foreign.listen(transport.port, '127.0.0.1');
    await once(foreign, 'listening', { signal: bounded() });
    await assert.rejects(connectVerifiedOwner({ port: transport.port, key }, () => true), /Owned maintenance channel unavailable/u);
    assert.equal(impostorSecure, 0);
    assert.equal(impostorBytes, 0);
  } finally { if (foreign) await closeServer(foreign); await transport?.close(); await fixture.dispose(); }
});

test('gate that closes during TLS verification cannot return a forwarding socket', { skip: !supported, timeout: 15_000 }, async () => {
  const { bindOwnedTransport, connectVerifiedOwner } = await import('./maintenance-owner-transport.mjs');
  const key = randomBytes(32);
  const fixture = await startFixture(key);
  let transport;
  try {
    transport = await bindOwnedTransport(fixture.child);
    transport.open(fixture.child);
    let checks = 0;
    await assert.rejects(connectVerifiedOwner({ port: transport.port, key }, () => ++checks === 1), /Owned maintenance channel unavailable/u);
    assert.equal(checks, 2);
  } finally { await transport?.close(); await fixture.dispose(); }
});

test('a gate error is an unavailable channel, never an uncaught forwarding error', { skip: !supported, timeout: 15_000 }, async () => {
  const { bindOwnedTransport, connectVerifiedOwner } = await import('./maintenance-owner-transport.mjs');
  const key = randomBytes(32);
  const fixture = await startFixture(key);
  let transport;
  try {
    transport = await bindOwnedTransport(fixture.child);
    transport.open(fixture.child);
    let checks = 0;
    await assert.rejects(connectVerifiedOwner({ port: transport.port, key }, () => {
      if (++checks === 2) throw new Error('private gate error');
      return true;
    }), /Owned maintenance channel unavailable/u);
    assert.equal(checks, 2);
  } finally { await transport?.close(); await fixture.dispose(); }
});

test('unsupported platforms do not create an owner transport', { skip: supported }, async () => {
  const { bindOwnedTransport, connectVerifiedOwner } = await import('./maintenance-owner-transport.mjs');
  await assert.rejects(bindOwnedTransport({}), /Owned maintenance channel unavailable/u);
  await assert.rejects(connectVerifiedOwner({port: 12345, key: randomBytes(32)}, () => true), /Owned maintenance channel unavailable/u);
});
