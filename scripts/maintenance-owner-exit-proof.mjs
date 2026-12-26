import { ChildProcess } from 'node:child_process';
import { createConnection } from 'node:net';

const unavailable = () => new Error('Owned child shutdown could not be verified.');
const roles = ['api', 'frontend'];
const timeout = 8_000;
const exact = (message, expected) => {
  if (!message || typeof message !== 'object' || Object.getPrototypeOf(message) !== Object.prototype ||
      Reflect.ownKeys(message).length !== Object.keys(expected).length) return false;
  const fields = Object.getOwnPropertyDescriptors(message);
  return Object.entries(expected).every(([key, value]) => Object.hasOwn(fields[key] ?? {}, 'value') && fields[key].value === value);
};

function active(child) {
  return child instanceof ChildProcess && child.connected && child.exitCode === null && child.signalCode === null;
}
function deadline(promise) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(unavailable()), timeout);
  })]).finally(() => clearTimeout(timer));
}
function messageFor(kind, bootId, role, port) {
  return { version: 1, kind, bootId, role, port };
}
function isPort(port) {
  return Number.isSafeInteger(port) && port > 0 && port <= 65535;
}

function observeChild(child, bootId, role) {
  if (!active(child)) throw unavailable();
  let phase = 'starting', port, failure = false;
  let ready, exited;
  const readySignal = new Promise(resolve => { ready = resolve; });
  const exitSignal = new Promise(resolve => { exited = resolve; });
  const onMessage = message => {
    if (phase === 'starting' && isPort(message?.port) && exact(message, messageFor('owner-proof-ready', bootId, role, message.port))) {
      port = message.port; phase = 'ready'; ready(true); return;
    }
    if (phase === 'closing' && exact(message, messageFor('owner-proof-closed', bootId, role, port))) {
      phase = 'acknowledged'; return;
    }
    failure = true; ready(false);
  };
  const disconnect = () => {
    if (phase !== 'acknowledged' && phase !== 'exited') { failure = true; ready(false); }
  };
  const onExit = (code, signal) => {
    const positive = !failure && phase === 'acknowledged' && code === 0 && signal === null;
    failure ||= !positive; phase = 'exited'; ready(false); exited(positive);
  };
  const onError = () => { failure = true; ready(false); exited(false); };
  child.on('message', onMessage);
  child.once('disconnect', disconnect);
  child.once('exit', onExit);
  child.once('error', onError);
  const send = kind => new Promise((resolve, reject) => {
    if (!active(child)) { reject(unavailable()); return; }
    try { child.send({ version: 1, kind, bootId, role }, error => error ? reject(unavailable()) : resolve()); }
    catch { reject(unavailable()); }
  });
  return Object.freeze({
    async start() { await deadline(send('owner-proof-start')); if (!await deadline(readySignal) || failure) throw unavailable(); return port; },
    async stop() {
      if (phase !== 'ready' || failure) throw unavailable();
      phase = 'closing';
      await deadline(send('owner-proof-close'));
      if (!await deadline(exitSignal) || failure) throw unavailable();
    },
    closed: () => !failure && phase === 'exited' && child.exitCode === 0 && child.signalCode === null,
    detach() {
      child.off('message', onMessage); child.off('disconnect', disconnect);
      child.off('exit', onExit); child.off('error', onError);
    },
  });
}

async function refused(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = value => { socket.destroy(); resolve(value); };
    socket.once('connect', () => finish(false));
    socket.once('error', error => finish(error.code === 'ECONNREFUSED'));
    socket.setTimeout(1_000, () => finish(false));
  });
}

/** Synthetic-only lifecycle observation; fixed inherited IPC, no signal/kill or command capability. */
export function observeSyntheticOwnedChildren(children, bootId) {
  if (!Array.isArray(children) || children.length !== 2 || children[0] === children[1] ||
      !children.every(active)) throw unavailable();
  const observers = children.map((child, index) => observeChild(child, bootId, roles[index]));
  let ports, stopped = false, started = false, terminal = false;
  return Object.freeze({
    async start() {
      if (started || terminal) throw unavailable();
      started = true;
      try {
        ports = await Promise.all(observers.map(observer => observer.start()));
        if (ports[0] === ports[1]) throw unavailable();
        return Object.freeze([...ports]);
      } catch { terminal = true; throw unavailable(); }
    },
    async stop() {
      if (!ports || stopped || terminal) throw unavailable();
      terminal = true; // one stop attempt, no fallback or forced close
      await Promise.all(observers.map(observer => observer.stop()));
      stopped = true;
    },
    async assertClosed() {
      if (!stopped || !ports || !observers.every(observer => observer.closed()) ||
          !(await Promise.all(ports.map(refused))).every(Boolean)) throw unavailable();
    },
    detach() { for (const observer of observers) observer.detach(); },
  });
}
