import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { withActualRuntimeLock } from './actual-runtime-lock.mjs';
import { createMaintenanceSupervisor } from './maintenance-supervisor.mjs';

const operationId = 'c0d3d5c1-c734-41aa-b098-0f76e3888c01';
const nextId = 'bc5a01d0-77ec-49d5-8223-a35624e19b3b';
const request = (id = operationId) => ({ version: 1, kind: 'backup', operationId: id });
const ack = (kind, id = operationId) => ({ version: 1, kind, operationId: id });
const deferred = () => Promise.withResolvers();

async function fixture(overrides = {}, { releaseError = false } = {}) {
  const owner = {};
  const restartedOwner = {};
  let currentOwner = owner;
  const calls = [];
  let locked = false;
  const step = (name, value = true) => async () => {
    assert.equal(locked, true, name + ' must hold the shared lock');
    calls.push(name);
    return value;
  };
  const supervisor = createMaintenanceSupervisor(owner, {
    withLock: async (run) => {
      assert.equal(locked, false);
      locked = true;
      calls.push('lock');
      try { await run(); } finally { calls.push('unlock'); locked = false; }
      if (releaseError) { calls.push('release-failed'); throw new Error('Unconfirmed lock release.'); }
    },
    preflight: step('preflight'),
    pauseForwarding: step('pause-forwarding'),
    drain: async (id) => step('drain', { owner: currentOwner, message: ack('backup-drained', id) })(),
    stopGracefully: async (id) => step('stop', {
      owner: currentOwner, message: ack('backup-closed', id), exitCode: 0, signal: null,
    })(),
    isApiPortRefused: step('port-refused'),
    archive: step('archive'),
    verifyActualReady: step('actual-ready'),
    restartOwnedApi: async () => {
      currentOwner = currentOwner === owner ? restartedOwner : {};
      return step('restart-api', currentOwner)();
    },
    verifyApiContextReady: async (candidate) => {
      assert.equal(candidate, currentOwner);
      return step('api-context-ready')();
    },
    resumeForwarding: async (candidate) => {
      assert.equal(candidate, currentOwner);
      assert.equal(locked, false, 'forwarding must remain paused until successful release');
      calls.push('resume-forwarding');
      return true;
    },
    ...overrides,
  });
  return { owner, restartedOwner, calls, supervisor };
}

const successfulOrder = [
  'lock', 'preflight', 'pause-forwarding', 'drain', 'stop', 'port-refused',
  'archive', 'actual-ready', 'restart-api', 'api-context-ready', 'unlock', 'resume-forwarding',
];

test('accepts only an exact backup intent from the inherited owner', async () => {
  const { supervisor, owner, restartedOwner, calls } = await fixture();
  for (const value of [
    null, [], {}, request('invalid'), request(operationId.toUpperCase()),
    { ...request(), kind: 'restore' }, { ...request(), path: '/private' },
    { ...request(), key: 'secret' }, { ...request(), pid: 123 },
    { ...request(), command: 'anything' }, { ...request(), version: 2 },
  ]) assert.equal(supervisor.receive(owner, value), false);
  assert.equal(supervisor.receive({}, request()), false);
  const accessor = { version: 1, kind: 'backup', get operationId() { assert.fail('must not evaluate accessor'); } };
  assert.equal(supervisor.receive(owner, accessor), false);
  assert.equal(supervisor.receive(owner, Object.assign(Object.create({ extra: true }), request())), false);
  assert.equal(supervisor.receive(owner, { ...request(), [Symbol('extra')]: true }), false);
  assert.deepEqual(calls, []);
  assert.equal(supervisor.status(), null);
  assert.equal(supervisor.receive(owner, request()), true);
  assert.equal(supervisor.receive(owner, request()), false);
  await supervisor.settled();
  assert.deepEqual(calls, successfulOrder);
  assert.deepEqual(supervisor.status(), {
    operationId, phase: 'complete', archive: 'verified', runtime: 'available',
  });
  assert.equal(Object.isFrozen(supervisor.status()), true);
  assert.equal(supervisor.receive(owner, request()), false);
  assert.equal(supervisor.receive(owner, request(nextId)), false);
  assert.equal(supervisor.receive(restartedOwner, request()), false);
  assert.equal(supervisor.receive(restartedOwner, request(nextId)), true);
  await supervisor.settled();
  assert.deepEqual(supervisor.status(), {
    operationId: nextId, phase: 'complete', archive: 'verified', runtime: 'available',
  });
});

test('held work retains the same lock with forwarding paused and rejects overlap', async () => {
  const held = deferred();
  const draining = deferred();
  let activeOwner;
  const { supervisor, owner, calls } = await fixture({
    drain: async (id) => {
      draining.resolve();
      await held.promise;
      return { owner: activeOwner, message: ack('backup-drained', id) };
    },
  });
  activeOwner = owner;
  assert.equal(supervisor.receive(owner, request()), true);
  await draining.promise;
  assert.deepEqual(calls, ['lock', 'preflight', 'pause-forwarding']);
  assert.equal(supervisor.status().phase, 'draining');
  assert.equal(supervisor.receive(owner, request(nextId)), false);
  assert.equal(supervisor.receive(owner, request()), false);
  held.resolve();
  await supervisor.settled();
  assert.deepEqual(calls, successfulOrder.filter((name) => name !== 'drain'));
});

test('a foreign or failed graceful close cannot authorize archive or restart', async () => {
  for (const badProof of [
    () => ({ owner: {}, message: ack('backup-closed'), exitCode: 0, signal: null }),
    (owner) => ({ owner, message: ack('backup-closed', nextId), exitCode: 0, signal: null }),
    (owner) => ({ owner, message: ack('backup-closed'), exitCode: 1, signal: null }),
    (owner) => ({ owner, message: ack('backup-closed'), exitCode: null, signal: 'SIGKILL' }),
    (owner) => ({ owner, message: { ...ack('backup-closed'), pid: 123 }, exitCode: 0, signal: null }),
    () => null,
  ]) {
    let own;
    const { supervisor, owner, calls } = await fixture({ stopGracefully: async () => badProof(own) });
    own = owner;
    assert.equal(supervisor.receive(owner, request()), true);
    await supervisor.settled();
    assert.deepEqual(calls, ['lock', 'preflight', 'pause-forwarding', 'drain', 'unlock']);
    assert.deepEqual(supervisor.status(), { operationId, phase: 'failed', archive: 'not-started', runtime: 'unknown' });
    assert.equal(supervisor.receive(owner, request(nextId)), false);
  }
});

test('an unverified drain never stops the API or releases forwarding', async () => {
  const { supervisor, owner, calls } = await fixture({ drain: async () => null });
  supervisor.receive(owner, request());
  await supervisor.settled();
  assert.deepEqual(calls, ['lock', 'preflight', 'pause-forwarding', 'unlock']);
  assert.equal(supervisor.status().archive, 'not-started');
  assert.equal(supervisor.receive(owner, request(nextId)), false);
});

test('foreign listener after graceful exit prevents canonical archive', async () => {
  const { supervisor, owner, calls } = await fixture({ isApiPortRefused: async () => false });
  supervisor.receive(owner, request());
  await supervisor.settled();
  assert.deepEqual(calls, ['lock', 'preflight', 'pause-forwarding', 'drain', 'stop', 'unlock']);
  assert.equal(supervisor.status().archive, 'not-started');
  assert.equal(supervisor.status().runtime, 'unknown');
});

test('archive failure is unknown and never automatically starts another runtime', async () => {
  const { supervisor, owner, calls } = await fixture({
    archive: async () => { throw new Error('private/path and secret'); },
  });
  supervisor.receive(owner, request());
  await supervisor.settled();
  assert.deepEqual(calls, ['lock', 'preflight', 'pause-forwarding', 'drain', 'stop', 'port-refused', 'unlock']);
  assert.deepEqual(supervisor.status(), { operationId, phase: 'failed', archive: 'unknown', runtime: 'unknown' });
  assert.equal(supervisor.receive(owner, request(nextId)), false);
});

test('verified archive cannot imply successful runtime or context recovery', async () => {
  for (const failure of ['verifyActualReady', 'restartOwnedApi', 'verifyApiContextReady', 'resumeForwarding']) {
    const { supervisor, owner, calls } = await fixture({ [failure]: async () => false });
    supervisor.receive(owner, request());
    await supervisor.settled();
    assert.equal(supervisor.status().phase, 'failed');
    assert.equal(supervisor.status().archive, 'verified');
    assert.equal(supervisor.status().runtime, 'unknown');
    assert.equal(calls.includes('resume-forwarding'), false);
    assert.equal(supervisor.receive(owner, request(nextId)), false);
  }
});

test('busy lock rejects without admitting any side effect', async () => {
  const { supervisor, owner, calls } = await fixture({ withLock: async () => { throw new Error('busy or stale'); } });
  supervisor.receive(owner, request());
  await supervisor.settled();
  assert.deepEqual(calls, []);
  assert.deepEqual(supervisor.status(), { operationId, phase: 'failed', archive: 'not-started', runtime: 'unknown' });
});


test('uncertain lock release leaves forwarding paused despite verified archive and ready child', async () => {
  const { supervisor, owner, restartedOwner, calls } = await fixture({}, { releaseError: true });
  assert.equal(supervisor.receive(owner, request()), true);
  await supervisor.settled();
  assert.deepEqual(calls, [...successfulOrder.filter((name) => name !== 'resume-forwarding'), 'release-failed']);
  assert.deepEqual(supervisor.status(), { operationId, phase: 'failed', archive: 'verified', runtime: 'unknown' });
  assert.equal(supervisor.receive(restartedOwner, request(nextId)), false);
});

test('rejects a stale restart owner or context mismatch without resuming forwarding', async () => {
  let original;
  const { supervisor, owner, calls } = await fixture({ restartOwnedApi: async () => original });
  original = owner;
  supervisor.receive(owner, request());
  await supervisor.settled();
  assert.equal(supervisor.status().archive, 'verified');
  assert.equal(supervisor.status().phase, 'failed');
  assert.deepEqual(calls, ['lock', 'preflight', 'pause-forwarding', 'drain', 'stop', 'port-refused', 'archive', 'actual-ready', 'unlock']);
});

test('shared actual runtime lock remains active through proof of context readiness', { skip: typeof process.getuid !== 'function' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'pb-supervisor-lock-'));
  try {
    await mkdir(join(root, '.local', 'hardened'), { mode: 0o700, recursive: true });
    const owner = {};
    const restartedOwner = {};
    const calls = [];
    const step = (name, result = true) => async () => {
      await assert.rejects(withActualRuntimeLock(root, async () => assert.fail('competing operation ran')), /already exists/);
      calls.push(name);
      return result;
    };
    const supervisor = createMaintenanceSupervisor(owner, {
      withLock: (run) => withActualRuntimeLock(root, run),
      preflight: step('preflight'),
      pauseForwarding: step('pause'),
      drain: step('drain', { owner, message: ack('backup-drained') }),
      stopGracefully: step('stop', { owner, message: ack('backup-closed'), exitCode: 0, signal: null }),
      isApiPortRefused: step('port'),
      archive: step('archive'),
      verifyActualReady: step('actual'),
      restartOwnedApi: step('restart', restartedOwner),
      verifyApiContextReady: step('context'),
      resumeForwarding: async (candidate) => {
        assert.equal(candidate, restartedOwner);
        await withActualRuntimeLock(root, async () => calls.push('resume'));
        return true;
      },
    });
    supervisor.receive(owner, request());
    await supervisor.settled();
    assert.equal(supervisor.status().phase, 'complete');
    assert.deepEqual(calls, ['preflight', 'pause', 'drain', 'stop', 'port', 'archive', 'actual', 'restart', 'context', 'resume']);
    await withActualRuntimeLock(root, async () => calls.push('next'));
    assert.equal(calls.at(-1), 'next');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('bounded completed IDs are never evicted to make a replay eligible', async () => {
  let owner = {};
  const initial = owner;
  const supervisor = createMaintenanceSupervisor(owner, {
    withLock: async (run) => run(),
    preflight: async () => true,
    pauseForwarding: async () => true,
    drain: async (id) => ({ owner, message: ack('backup-drained', id) }),
    stopGracefully: async (id) => ({ owner, message: ack('backup-closed', id), exitCode: 0, signal: null }),
    isApiPortRefused: async () => true,
    archive: async () => true,
    verifyActualReady: async () => true,
    restartOwnedApi: async () => (owner = {}),
    verifyApiContextReady: async () => true,
    resumeForwarding: async () => true,
  });
  const idAt = (index) => 'c0d3d5c1-c734-41aa-b098-' + String(index).padStart(12, '0');
  for (let index = 0; index < 128; index++) {
    assert.equal(supervisor.receive(owner, request(idAt(index))), true);
    await supervisor.settled();
  }
  assert.equal(supervisor.status().phase, 'complete');
  assert.equal(supervisor.receive(initial, request(idAt(128))), false);
  assert.equal(supervisor.receive(owner, request(idAt(0))), false);
  assert.equal(supervisor.receive(owner, request(idAt(128))), false);
});

test('actual private inherited child channels cannot exchange owner identities', { timeout: 10_000 }, async () => {
  // Disconnected synthetic children: fixed messages only, no API, ledger, disk or network.
  const source = `
    process.on('disconnect', () => process.exit(0));
    process.on('message', (message) => {
      if (message.kind === 'fixture-drain') {
        process.send({version: 1, kind: 'backup-drained', operationId: message.operationId});
      } else if (message.kind === 'fixture-close') {
        process.send({version: 1, kind: 'backup-closed', operationId: message.operationId}, () => process.exit(0));
      }
    });
    process.send(${JSON.stringify(request())});
  `;
  const child = () => spawn(process.execPath, ['-e', source], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {}, windowsHide: true,
  });
  const owner = child();
  const foreign = child();
  const ownerExited = once(owner, 'exit');
  const foreignExited = once(foreign, 'exit');
  const firstOwnedMessage = once(owner, 'message');
  const firstForeignMessage = once(foreign, 'message');
  const nextOwner = {};
  const calls = [];
  const supervisor = createMaintenanceSupervisor(owner, {
    withLock: async (run) => run(),
    preflight: async () => true,
    pauseForwarding: async () => true,
    drain: async (id) => {
      const received = once(owner, 'message');
      owner.send({ kind: 'fixture-drain', operationId: id });
      const [message] = await received;
      return { owner, message };
    },
    stopGracefully: async (id) => {
      const received = once(owner, 'message');
      owner.send({ kind: 'fixture-close', operationId: id });
      const [message] = await received;
      const [exitCode, signal] = await ownerExited;
      return { owner, message, exitCode, signal };
    },
    isApiPortRefused: async () => true,
    archive: async () => { calls.push('archive'); return true; },
    verifyActualReady: async () => true,
    restartOwnedApi: async () => nextOwner,
    verifyApiContextReady: async () => true,
    resumeForwarding: async () => true,
  });
  try {
    const [foreignMessage] = await firstForeignMessage;
    assert.equal(supervisor.receive(foreign, foreignMessage), false);
    assert.deepEqual(calls, []);
    const [ownedMessage] = await firstOwnedMessage;
    assert.equal(supervisor.receive(owner, ownedMessage), true);
    await supervisor.settled();
    assert.deepEqual(calls, ['archive']);
    assert.equal(supervisor.status().phase, 'complete');
    assert.equal(supervisor.receive(owner, request(nextId)), false);
    assert.equal(supervisor.receive(foreign, request(nextId)), false);
  } finally {
    if (owner.connected) owner.disconnect();
    if (foreign.connected) foreign.disconnect();
    await Promise.all([ownerExited, foreignExited]);
  }
});
