import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, lstat, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as runtimeLock from './actual-runtime-lock.mjs';

const linux = process.platform === 'linux';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pb-owner-marker-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const hardened = join(root, '.local', 'hardened');
  await mkdir(join(root, '.local'), { mode: 0o700 });
  await mkdir(hardened, { mode: 0o700 });
  await writeFile(join(hardened, '.runtime-owner-fixture'), 'personal-budget-synthetic-owner-v1\n', { mode: 0o600 });
  return { root, hardened, marker: join(hardened, '.runtime-owner.json'), lock: join(hardened, '.runtime-operation.lock') };
}

test('existing ordinary lock variants refuse any active, stale, malformed or symlinked owner marker without invoking operation', { skip: !linux }, async t => {
  for (const kind of ['regular', 'symlink']) {
    const f = await fixture(t);
    if (kind === 'regular') await writeFile(f.marker, 'unresolved synthetic marker', { mode: 0o600 });
    else {
      await writeFile(join(f.hardened, 'foreign'), 'foreign synthetic', { mode: 0o600 });
      await symlink(join(f.hardened, 'foreign'), f.marker);
    }
    const before = await lstat(f.marker);
    for (const run of [runtimeLock.withActualRuntimeLock, runtimeLock.withActualRuntimeLockLease]) {
      let entered = false;
      await assert.rejects(run(f.root, async () => { entered = true; }), /owner/i);
      assert.equal(entered, false);
    }
    assert.equal((await lstat(f.marker)).ino, before.ino);
    await assert.rejects(lstat(f.lock), { code: 'ENOENT' });
  }
});

const runtime = { imageId: 'sha256:' + 'b'.repeat(64), platform: 'linux/amd64' };
const fakeChild = `
import { createServer } from 'node:net';
let server, bootId, role, port;
process.on('message', message => {
  if (message.kind === 'owner-proof-start') {
    bootId=message.bootId;role=message.role;
    server=createServer(socket=>socket.destroy());
    server.listen({host:'127.0.0.1',port:0},()=>{
      port=server.address().port;
      process.send({version:1,kind:'owner-proof-ready',bootId,role,port});
    });
  } else if (message.kind === 'owner-proof-close') {
    server.close(()=>{
      if (process.argv[1] === 'no-ack') { process.disconnect(); return; }
      process.send({version:1,kind:'owner-proof-closed',bootId,role,port},()=>process.disconnect());
    });
  }
});
`;
const { spawn } = await import('node:child_process');
const { once } = await import('node:events');
const { createServer } = await import('node:net');
const { rename } = await import('node:fs/promises');

function startChild(t, mode = 'healthy') {
  const child = spawn(process.execPath, ['--input-type=module', '-e', fakeChild, mode], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { PATH: process.env.PATH },
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM'); // cleanup of own disposable test child only
      await exited;
    }
  });
  return child;
}
async function claim(f, parent) {
  return runtimeLock.withActualRuntimeLockLease(f.root, lease => runtimeLock.claimSyntheticRuntimeOwner(f.root, lease, parent, runtime));
}
async function claimed(t, f) {
  const parent = {};
  const owner = await claim(f, parent);
  t.after(() => runtimeLock.abandonSyntheticRuntimeOwner(f.root, owner, parent).catch(() => undefined));
  return { owner, parent };
}
function owned(f, binding, operation) {
  return runtimeLock.withSyntheticOwnedRuntimeLockLease(f.root, binding.owner, binding.parent, operation);
}

test('marker claim is durable, private, immutable and bound to the exact live parent capability', { skip: !linux }, async t => {
  const f = await fixture(t), other = await fixture(t);
  const parent = {};
  const owner = await claim(f, parent);
  t.after(() => runtimeLock.abandonSyntheticRuntimeOwner(f.root, owner, parent).catch(() => undefined));
  const before = await lstat(f.marker);
  assert.equal(before.mode & 0o777, 0o600); assert.equal(before.nlink, 1);
  const bytes = await readFile(f.marker, 'utf8');
  const record = JSON.parse(bytes);
  assert.deepEqual(Object.keys(record).sort(), ['bootId', 'imageId', 'platform', 'version']);
  assert.match(record.bootId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.equal(record.imageId, runtime.imageId);
  assert.equal(await runtimeLock.inspectRuntimeOwnerPresence(f.root), 'unresolved');
  for (const [root, token, identity] of [[other.root, owner, parent], [f.root, {...owner}, parent], [f.root, owner, {}], [f.root, undefined, parent]]) {
    let entered = false;
    await assert.rejects(runtimeLock.withSyntheticOwnedRuntimeLockLease(root, token, identity, async () => { entered = true; }), /owner/i);
    assert.equal(entered, false);
  }
  await owned(f, { owner, parent }, async lease => runtimeLock.assertActualRuntimeLockHeld(f.root, lease));
  assert.equal(await readFile(f.marker, 'utf8'), bytes);
  await runtimeLock.abandonSyntheticRuntimeOwner(f.root, owner, parent);
  await assert.rejects(owned(f, { owner, parent }, async () => 'must not run'), /owner/i);
  await assert.rejects(runtimeLock.withActualRuntimeLock(f.root, async () => 'must not run'), /owner/i);
  assert.equal((await lstat(f.marker)).ino, before.ino);
});

test('marker cannot be created on an unmarked root or outside a live lease', { skip: !linux }, async t => {
  const f = await fixture(t);
  await assert.rejects(runtimeLock.claimSyntheticRuntimeOwner(f.root, {}, {}, runtime), /lease/i);
  await rm(join(f.hardened, '.runtime-owner-fixture'));
  await assert.rejects(claim(f, {}), /owner/i);
  await assert.rejects(lstat(f.marker), { code: 'ENOENT' });
});

test('exact owned API/frontend graceful exits and refused endpoints allow marker retirement under a fresh lease', { skip: !linux }, async t => {
  const f = await fixture(t), binding = await claimed(t, f);
  const children = [startChild(t), startChild(t)];
  const ports = await owned(f, binding, lease => runtimeLock.attachSyntheticRuntimeChildren(f.root, lease, binding.owner, binding.parent, children));
  assert.notEqual(ports[0], ports[1]);
  await assert.rejects(runtimeLock.withActualRuntimeLock(f.root, async () => 'must not run'), /owner/i);
  await owned(f, binding, lease => runtimeLock.closeSyntheticRuntimeChildren(f.root, lease, binding.owner, binding.parent));
  assert.equal(children[0].exitCode, 0); assert.equal(children[1].exitCode, 0);
  await owned(f, binding, lease => runtimeLock.retireSyntheticRuntimeOwner(f.root, lease, binding.owner, binding.parent));
  await assert.rejects(lstat(f.marker), { code: 'ENOENT' });
  assert.equal(await runtimeLock.inspectRuntimeOwnerPresence(f.root), 'absent');
  assert.equal(await runtimeLock.withActualRuntimeLock(f.root, async (...args) => args.length), 0);
  await assert.rejects(owned(f, binding, async () => 'must not run'), /owner/i);
});

test('unacknowledged exact child exit never retires marker even when ports are refused', { skip: !linux }, async t => {
  const f = await fixture(t), binding = await claimed(t, f);
  const children = [startChild(t, 'no-ack'), startChild(t)];
  await owned(f, binding, lease => runtimeLock.attachSyntheticRuntimeChildren(f.root, lease, binding.owner, binding.parent, children));
  await assert.rejects(owned(f, binding, lease => runtimeLock.closeSyntheticRuntimeChildren(f.root, lease, binding.owner, binding.parent)), /owner/i);
  await assert.rejects(owned(f, binding, lease => runtimeLock.retireSyntheticRuntimeOwner(f.root, lease, binding.owner, binding.parent)), /owner/i);
  assert.equal(await runtimeLock.inspectRuntimeOwnerPresence(f.root), 'unresolved');
});

test('foreign rebind after graceful exit prevents retirement, never contacts foreign application bytes', { skip: !linux }, async t => {
  const f = await fixture(t), binding = await claimed(t, f);
  const children = [startChild(t), startChild(t)];
  const ports = await owned(f, binding, lease => runtimeLock.attachSyntheticRuntimeChildren(f.root, lease, binding.owner, binding.parent, children));
  await owned(f, binding, lease => runtimeLock.closeSyntheticRuntimeChildren(f.root, lease, binding.owner, binding.parent));
  let bytes = 0;
  const foreign = createServer(socket => { socket.on('data', chunk => { bytes += chunk.length; }); socket.on('end', () => socket.destroy()); });
  foreign.listen({ host: '127.0.0.1', port: ports[0], exclusive: true });
  await once(foreign, 'listening');
  t.after(() => new Promise(resolve => foreign.close(resolve)));
  await assert.rejects(owned(f, binding, lease => runtimeLock.retireSyntheticRuntimeOwner(f.root, lease, binding.owner, binding.parent)), /owner/i);
  assert.equal(await runtimeLock.inspectRuntimeOwnerPresence(f.root), 'unresolved');
  assert.equal(bytes, 0);
});

test('replaced private marker is never unlinked or accepted with old owner capability', { skip: !linux }, async t => {
  const f = await fixture(t), binding = await claimed(t, f);
  await rename(f.marker, f.marker + '.preserved');
  await writeFile(f.marker, 'replacement synthetic', { mode: 0o600 });
  await assert.rejects(owned(f, binding, async () => 'must not run'), /owner/i);
  assert.equal(await readFile(f.marker, 'utf8'), 'replacement synthetic');
  assert.equal(await runtimeLock.inspectRuntimeOwnerPresence(f.root), 'unresolved');
});

test('forced or unexpected owned child exit is never graceful shutdown proof', { skip: !linux }, async t => {
  const f = await fixture(t), binding = await claimed(t, f);
  const children = [startChild(t), startChild(t)];
  await owned(f, binding, lease => runtimeLock.attachSyntheticRuntimeChildren(f.root, lease, binding.owner, binding.parent, children));
  const exited = once(children[0], 'exit');
  children[0].kill('SIGTERM'); // synthetic fault only, never a production fallback
  const [code, signal] = await exited;
  assert.equal(code, null); assert.equal(signal, 'SIGTERM');
  await assert.rejects(owned(f, binding, lease => runtimeLock.closeSyntheticRuntimeChildren(f.root, lease, binding.owner, binding.parent)), /owner/i);
  await assert.rejects(owned(f, binding, lease => runtimeLock.retireSyntheticRuntimeOwner(f.root, lease, binding.owner, binding.parent)), /owner/i);
  assert.equal(await runtimeLock.inspectRuntimeOwnerPresence(f.root), 'unresolved');
});

test('owner marker ownership mode changes cannot be repaired by rewriting or silently reusing the token', { skip: !linux }, async t => {
  const f = await fixture(t), binding = await claimed(t, f);
  const previous = await readFile(f.marker, 'utf8');
  await chmod(f.marker, 0o644);
  await assert.rejects(owned(f, binding, async () => 'must not run'), /owner/i);
  assert.equal(await readFile(f.marker, 'utf8'), previous);
  assert.equal((await lstat(f.marker)).mode & 0o777, 0o644);
  await assert.rejects(runtimeLock.withActualRuntimeLock(f.root, async () => 'must not run'), /owner/i);
});
