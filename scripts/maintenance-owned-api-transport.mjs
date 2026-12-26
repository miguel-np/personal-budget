import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { Socket } from 'node:net';
import { createMaintenanceAdmission, registerMaintenanceAdmissionHooks } from './maintenance-admission.mjs';
import { ownerServerTlsOptions, acceptOwnedSocket } from './maintenance-owner-transport.mjs';

const unavailable = () => new Error('Owned API transport could not be verified.');
function applyHttpOptions(server, options) {
  // Fastify's custom factory bypasses its default HTTP1 server configuration.
  server.keepAliveTimeout = options.keepAliveTimeout;
  server.requestTimeout = options.requestTimeout;
  server.setTimeout(options.connectionTimeout);
  if (options.maxRequestsPerSocket > 0) server.maxRequestsPerSocket = options.maxRequestsPerSocket;
}
function track(set, socket) {
  if (set.has(socket)) return;
  set.add(socket); socket.once('close', () => set.delete(socket));
}
function closed(set) { return Promise.all([...set].map(socket => new Promise(resolve => socket.once('close', resolve)))); }

/** Same real Fastify handler on the canonical primary and transferred private
 * TLS sockets. The secondary never opens a listener on its own.
 */
export function createOwnedApiTransport(key, privatePort, initiallyFenced=false) {
  if (!Number.isSafeInteger(privatePort) || privatePort < 1 || privatePort > 65535) throw unavailable();
  const admission = createMaintenanceAdmission(initiallyFenced);
  const directSockets = new Set(), rawSockets = new Set(), secureSockets = new Set();
  let primary, secondary, app, closing = false, installed = false;
  const trustedRuntime = Object.freeze({
    serverFactory(handler, options) {
      if (primary || secondary) throw unavailable();
      primary = createHttpServer(options.http, handler);
      secondary = createHttpsServer(ownerServerTlsOptions(key), handler);
      for (const server of [primary, secondary]) applyHttpOptions(server, options);
      primary.on('connection', socket => track(directSockets, socket));
      secondary.on('secureConnection', socket => track(secureSockets, socket));
      // Never permit upgrade tunnelling or arbitrary CONNECT through either.
      for (const server of [primary, secondary]) {
        server.on('upgrade', (_req, socket) => socket.destroy());
        server.on('connect', (_req, socket) => socket.destroy());
      }
      return primary;
    },
    installOuterAdmission(instance) {
      if (installed) throw unavailable();
      installed = true; registerMaintenanceAdmissionHooks(instance, admission);
    },
  });
  return Object.freeze({
    trustedRuntime,
    bind(instance) {
      if (app || !primary || !secondary || !installed || instance.server !== primary || secondary.listening) throw unavailable();
      app = instance;
      // Preserve Fastify's actual malformed-client rejection on the second
      // HTTP parser; nothing is logged by the transport itself.
      for (const listener of primary.listeners('clientError')) secondary.on('clientError', listener);
    },
    accept(message, socket) {
      if (!(socket instanceof Socket)) return false;
      if (!app || closing || !['open','fenced'].includes(admission.state) || secondary.listening || socket.localPort !== privatePort) { socket.destroy(); return false; }
      track(rawSockets, socket);
      return acceptOwnedSocket(secondary, message, socket);
    },
    admit() {return admission.admit();},
    drain(timeoutMs) { return admission.drain(timeoutMs); },
    get state() { return admission.state; },
    async close(runtime) {
      if (!app || runtime.app !== app || closing || admission.state !== 'drained') throw unavailable();
      closing = true;
      // Only after admitted work has settled: close private network handles,
      // including incomplete handshakes, then the real app/inbox/SDK lifecycle.
      const rawClosed = closed(rawSockets), secureClosed = closed(secureSockets);
      secondary.closeIdleConnections();
      for (const socket of [...rawSockets, ...secureSockets]) socket.destroy();
      await Promise.all([rawClosed, secureClosed]);
      const directClosed = closed(directSockets);
      await Promise.all([runtime.close(), directClosed]);
      if (primary.listening || secondary.listening || directSockets.size || rawSockets.size || secureSockets.size) throw unavailable();
    },
  });
}
