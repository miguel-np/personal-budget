import { request } from 'node:http';
import { pipeline } from 'node:stream/promises';

const hopByHop = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'expect',
]);
const canonicalPath = /^\/[A-Za-z0-9._~:@/-]*$/u;
const dynamicPrefix = /^\/(?:api|health|ready)/iu;
const failure = () => new Error('Owned frontend forwarding unavailable.');

function pathOf(rawUrl) {
  if (typeof rawUrl !== 'string' || /[\u0000-\u0020\u007f#]/u.test(rawUrl)) return null;
  const path = rawUrl.split('?', 1)[0];
  if (!canonicalPath.test(path) || path.includes('//') || path.split('/').some(part => part === '.' || part === '..')) return null;
  return path;
}

export function isOwnedDynamicRequest(method, rawUrl) {
  const path = pathOf(rawUrl);
  return path === null || dynamicPrefix.test(path) || !['GET', 'HEAD'].includes(method);
}

export function allowedOwnedForwardRoute(method, rawUrl) {
  const path = pathOf(rawUrl);
  if (!path || !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method)) return false;
  if (path === '/ready' || path === '/health') return rawUrl === path && ['GET', 'HEAD'].includes(method);
  return path.startsWith('/api/v1/') && !path.endsWith('/');
}

function connectionValues(headers) {
  return String(headers.connection ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
}

export function acceptsForwardHeaders(headers) {
  // A browser never needs arbitrary Connection nominations or Expect handling.
  return headers.expect === undefined && connectionValues(headers).every(value => value === 'close' || value === 'keep-alive');
}

function endToEndHeaders(headers) {
  const nominated = new Set(connectionValues(headers));
  return Object.fromEntries(Object.entries(headers).filter(([name, value]) =>
    value !== undefined && !hopByHop.has(name.toLowerCase()) && !nominated.has(name.toLowerCase())));
}

function responseHeaders(headers) {
  return {
    ...endToEndHeaders(headers),
    connection: 'close',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
  };
}

export function replyToGateway(response, decision) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) { response.destroy(); return; }
  const body = JSON.stringify(decision.body);
  response.writeHead(decision.statusCode, {
    ...decision.headers, Connection: 'close', 'Content-Length': Buffer.byteLength(body),
  });
  response.end(body);
}

const errorHeaders = {
  'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
};

export function gatewayUnavailable() {
  return { kind: 'response', statusCode: 503, headers: errorHeaders, body: {
    error: { code: 'MAINTENANCE_PENDING', message: 'La aplicación está en mantenimiento.' },
  } };
}

export function gatewayInvalid() {
  return { kind: 'response', statusCode: 400, headers: errorHeaders, body: {
    error: { code: 'REQUEST_METADATA_INVALID', message: 'Los datos de la solicitud no son válidos.' },
  } };
}

/** Node may buffer a ClientRequest before assigning its socket on the next tick.
 * Recheck at the first nonempty application write on this exact authenticated
 * TLSSocket, not just at the earlier secureConnect or request constructor.
 */
export function guardFirstOwnerWrite(socket, maySend) {
  let started = false;
  const write = socket.write.bind(socket);
  socket.write = (chunk, ...args) => {
    if (!started) {
      if (!maySend()) { socket.destroy(failure()); return false; }
      started = chunk.length > 0;
    }
    return write(chunk, ...args);
  };
}

export function destroyVerifiedSocket(socket) {
  if (!socket || socket.closed) return Promise.resolve();
  return new Promise(resolve => {
    socket.once('close', resolve);
    socket.destroy();
  });
}

function relayResponse(incoming, response) {
  if (typeof incoming.statusCode !== 'number' || incoming.statusCode === 101 || response.destroyed) {
    incoming.destroy();
    return Promise.reject(failure());
  }
  response.writeHead(incoming.statusCode, responseHeaders(incoming.headers));
  return pipeline(incoming, response);
}

/** No Agent and no alternative network dial: exactly one verified socket. */
export function relayVerifiedHttp(incoming, response, socket, maySend, signal) {
  return new Promise((resolve, reject) => {
    if (!maySend() || signal.aborted) { reject(failure()); return; }
    guardFirstOwnerWrite(socket, maySend);
    let used = false;
    const upstream = request({
      method: incoming.method, path: incoming.url,
      headers: { ...endToEndHeaders(incoming.headers), connection: 'close' },
      createConnection() {
        if (used || signal.aborted || !maySend()) throw failure();
        used = true;
        return socket;
      },
      signal,
    }, reply => { void relayResponse(reply, response).then(resolve, reject); });
    upstream.once('error', reject);
    upstream.once('upgrade', (_reply, peer) => { peer.destroy(); reject(failure()); });
    upstream.once('connect', (_reply, peer) => { peer.destroy(); reject(failure()); });
    incoming.pipe(upstream);
  });
}
