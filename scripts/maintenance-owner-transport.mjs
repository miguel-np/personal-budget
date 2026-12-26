import { ChildProcess } from 'node:child_process';
import { constants } from 'node:crypto';
import { once } from 'node:events';
import { createServer, Socket } from 'node:net';
import { connect, Server as TlsServer } from 'node:tls';

const identity = 'pb-maintenance-owner-v1';
const cipher = 'DHE-PSK-AES256-GCM-SHA384';
const standardCipher = 'TLS_DHE_PSK_WITH_AES_256_GCM_SHA384';
const tlsOptions = Object.freeze({
  ciphers: cipher, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2',
  secureOptions: constants.SSL_OP_NO_TICKET | constants.SSL_OP_NO_RENEGOTIATION,
});
const unavailable = () => new Error('Owned maintenance channel unavailable.');
const validKey = key => Buffer.isBuffer(key) && key.length === 32;
const validOwner = owner => owner instanceof ChildProcess && owner.connected && owner.exitCode === null && owner.signalCode === null;
const supported = () => process.platform === 'linux';

export function ownerServerTlsOptions(key) {
  if (!supported() || !validKey(key)) throw unavailable();
  const ownedKey = Buffer.from(key);
  return {
    ...tlsOptions, dhparam: 'auto',
    pskCallback: (_, candidate) => candidate === identity ? ownedKey : null,
  };
}

function isSocketMessage(message) {
  if (message === null || typeof message !== 'object' || Object.getPrototypeOf(message) !== Object.prototype ||
      Reflect.ownKeys(message).length !== 2) return false;
  const fields = Object.getOwnPropertyDescriptors(message);
  return fields.version?.value === 1 && fields.kind?.value === 'maintenance-socket';
}

export function acceptOwnedSocket(server, message, socket) {
  if (!(socket instanceof Socket)) return false;
  if (!(server instanceof TlsServer) || !isSocketMessage(message)) {
    socket.destroy();
    return false;
  }
  try {
    server.emit('connection', socket);
    socket.resume();
    return true;
  } catch {
    socket.destroy();
    return false;
  }
}

/**
 * Internal parent-owned listener. Only inherited IPC can transfer a socket
 * to its exact owned child. There is no plaintext HTTP proxy and no browser
 * input to this capability. One listener is retired with its owner.
 */
export async function bindOwnedTransport(owner, requestedPort = 0) {
  if (!supported() || !validOwner(owner) || !Number.isSafeInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) throw unavailable();
  let state = 'new';
  let closing = null;
  const pending = new Set();
  const pause = async () => {
    state = 'paused';
    await Promise.all(pending);
  };
  const server = createServer({ pauseOnConnect: true }, socket => {
    if (state !== 'open' || !validOwner(owner) || pending.size >= 32) {
      socket.destroy();
      return;
    }
    let settle;
    const transfer = new Promise(resolve => { settle = resolve; });
    pending.add(transfer);
    const finish = error => {
      if (error) socket.destroy();
      pending.delete(transfer);
      settle();
    };
    try { owner.send({ version: 1, kind: 'maintenance-socket' }, socket, finish); }
    catch (error) { finish(error); }
  });
  const retire = () => { void pause(); };
  owner.once('exit', retire);
  owner.once('disconnect', retire);
  owner.once('error', retire);
  try {
    server.listen({ host: '127.0.0.1', port: requestedPort, exclusive: true });
    await once(server, 'listening');
  } catch {
    owner.off('exit', retire);
    owner.off('disconnect', retire);
    owner.off('error', retire);
    if (server.listening) server.close();
    throw unavailable();
  }
  const port = server.address().port;
  server.on('error', retire);
  return Object.freeze({
    port,
    open(candidate) {
      if (candidate !== owner || state !== 'new' || !validOwner(owner)) return false;
      state = 'open';
      return true;
    },
    pause,
    close() {
      closing ??= pause().then(() => new Promise((resolve, reject) => {
        server.close(error => error ? reject(unavailable()) : resolve());
      })).finally(() => {
        owner.off('exit', retire);
        owner.off('disconnect', retire);
        owner.off('error', retire);
      });
      return closing;
    },
  });
}

function isVerified(socket) {
  return socket.getProtocol() === 'TLSv1.2' &&
    socket.getCipher()?.standardName === standardCipher && !socket.isSessionReused();
}

function validCapability(capability) {
  return capability && Number.isSafeInteger(capability.port) && capability.port > 0 &&
    capability.port <= 65535 && validKey(capability.key);
}

function forwardingAllowed(mayForward) {
  try { return mayForward() === true; } catch { return false; }
}

/**
 * PSK authentication has no certificate. Keep TLS authorization required,
 * accepting a certificate-free identity only for the fresh exact PSK suite.
 * The handshake proves the peer before the caller can send HTTP bytes.
 */
export async function connectVerifiedOwner(capability, mayForward) {
  if (!supported() || !validCapability(capability) || !forwardingAllowed(mayForward)) throw unavailable();
  const port = capability.port, key = Buffer.from(capability.key);
  return new Promise((resolve, reject) => {
    let socket;
    try {
      socket = connect({
        ...tlsOptions, host: '127.0.0.1', port,
        rejectUnauthorized: true,
        checkServerIdentity: (host, certificate) => host === '127.0.0.1' &&
          certificate !== null && typeof certificate === 'object' && Reflect.ownKeys(certificate).length === 0 &&
          socket && isVerified(socket) ? undefined : unavailable(),
        pskCallback: () => ({ identity, psk: key }),
      });
    } catch { reject(unavailable()); return; }
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(unavailable());
    };
    socket.on('error', fail);
    socket.once('close', fail);
    socket.setTimeout(5_000, fail);
    socket.once('secureConnect', () => {
      if (socket.authorized !== true || !isVerified(socket) || !forwardingAllowed(mayForward)) { fail(); return; }
      settled = true;
      socket.setTimeout(0);
      socket.disableRenegotiation();
      resolve(socket);
    });
  });
}
