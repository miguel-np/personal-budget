import { STATUS_CODES } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { acceptsLocalCredential, localAccessChallenge } from '../packages/app-config/src/local-access.ts';
import { validateRequestBoundary } from '../services/api/src/request-boundary.ts';
import { createMaintenanceAdmission } from './maintenance-admission.mjs';
import { connectVerifiedOwner } from './maintenance-owner-transport.mjs';
import { createMaintenanceRequestGate } from './maintenance-request-gate.mjs';
import {
  acceptsForwardHeaders, allowedOwnedForwardRoute, destroyVerifiedSocket, gatewayInvalid,
  gatewayUnavailable, isOwnedDynamicRequest, relayVerifiedHttp, replyToGateway,
} from './maintenance-frontend-http.mjs';

const bootPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const failure = () => new Error('Owned frontend forwarding unavailable.');

function copyOwner(owner) {
  if (!owner || typeof owner.bootId !== 'string' || !bootPattern.test(owner.bootId) ||
      !Number.isSafeInteger(owner.port) || owner.port < 1 || owner.port > 65535 ||
      !Buffer.isBuffer(owner.key) || owner.key.length !== 32) throw failure();
  return { bootId: owner.bootId, port: owner.port, key: Buffer.from(owner.key) };
}

function rejectUpgrade(socket, decision) {
  if (socket.destroyed) return;
  const body = JSON.stringify(decision.body);
  const headers = { ...decision.headers, Connection: 'close', 'Content-Length': Buffer.byteLength(body) };
  const wire = ['HTTP/1.1 ' + decision.statusCode + ' ' + STATUS_CODES[decision.statusCode],
    ...Object.entries(headers).map(([name, value]) => name + ': ' + value), '', body].join('\r\n');
  socket.end(wire);
}

function observeDisconnect(request, response, abort) {
  const close = () => { if (!response.writableFinished) abort.abort(); };
  const cancel = () => abort.abort();
  request.once('aborted', cancel);
  request.once('error', cancel);
  response.once('close', close);
  if (request.aborted || response.destroyed) cancel();
  return () => {
    request.off('aborted', cancel);
    request.off('error', cancel);
    response.off('close', close);
  };
}

/** Internal loopback gateway only. Every forwarding lease belongs to exactly
 * one owner and remains acquired until both the HTTP relay and its verified
 * socket finish. The API's independent drain proves handler settlement.
 */
export function createOwnedFrontendProxy(options) {
  let owner = copyOwner(options.owner);
  let admission = createMaintenanceAdmission();
  let terminal = false;
  let enabledOnce = false;
  let enabling = false;
  let draining = null;
  let replacing = false;
  const active = new Set();
  const enabled = () => enabledOnce && !terminal && admission.state === 'open';
  const gate = createMaintenanceRequestGate({
    validateBoundary: validateRequestBoundary,
    ...(options.localAccessToken ? {
      acceptsCredential: acceptsLocalCredential(options.localAccessToken), challenge: localAccessChallenge,
    } : {}),
    allowedOrigins: options.allowedOrigins,
    frontendPort: options.frontendPort,
    mayForward: enabled,
    readStatus: () => terminal || !enabledOnce ? undefined : options.readStatus(),
    allowedForwardRoute: allowedOwnedForwardRoute,
  });

  function maySend(binding, request, abort) {
    return enabled() && binding === owner && !abort.signal.aborted &&
      gate.inspect(request).kind === 'forward' && acceptsForwardHeaders(request.headers);
  }

  async function forward(request, response) {
    const binding = owner;
    const release = admission.tryAcquire();
    if (!release || terminal) { release?.(); replyToGateway(response, gatewayUnavailable()); return; }
    const abort = new AbortController();
    const detach = observeDisconnect(request, response, abort);
    active.add(abort);
    const permitted = () => maySend(binding, request, abort);
    let socket;
    try {
      socket = await connectVerifiedOwner(binding, permitted);
      if (!permitted()) throw failure();
      await relayVerifiedHttp(request, response, socket, permitted, abort.signal);
    } catch { replyToGateway(response, gatewayUnavailable()); }
    finally {
      detach();
      await destroyVerifiedSocket(socket);
      active.delete(abort);
      release();
    }
  }

  function middleware(request, response, next) {
    if (!isOwnedDynamicRequest(request.method, request.url)) { next(); return; }
    const decision = gate.inspect(request);
    if (decision.kind === 'response') { replyToGateway(response, decision); return; }
    if (!acceptsForwardHeaders(request.headers)) { replyToGateway(response, gatewayInvalid()); return; }
    void forward(request, response);
  }

  function rejectProtocol(request, socket) {
    const decision = gate.inspect(request);
    rejectUpgrade(socket, decision.kind === 'response' ? decision : gatewayUnavailable());
  }

  function rejectExpectation(request, response) {
    const decision = gate.inspect(request);
    replyToGateway(response, decision.kind === 'response' ? decision : gatewayInvalid());
  }

  async function enable() {
    if (terminal || enabledOnce || enabling) return false;
    enabling = true;
    const permitted = () => !terminal && !enabledOnce;
    let probe;
    try {
      await options.assertOwner?.(owner.port);
      probe = await connectVerifiedOwner(owner, permitted);
      await destroyVerifiedSocket(probe);
      await options.assertOwner?.(owner.port);
      if (!permitted()) return false;
      enabledOnce = true;
      return true;
    } catch { terminal = true; return false; }
    finally { enabling = false; }
  }

  async function resume(previousBootId, candidate) {
    if (terminal || !enabledOnce || replacing || admission.state !== 'drained' || active.size !== 0 ||
        owner.bootId !== previousBootId) return false;
    let next;
    try { next = copyOwner(candidate); } catch { return false; }
    if (next.bootId === owner.bootId || timingSafeEqual(next.key, owner.key)) return false;
    const previous = owner;
    replacing = true;
    const permitted = () => !terminal && owner === previous && admission.state === 'drained' && active.size === 0;
    let probe;
    try {
      await options.assertOwner?.(next.port);
      probe = await connectVerifiedOwner(next, permitted);
      await destroyVerifiedSocket(probe);
      await options.assertOwner?.(next.port);
      if (!permitted()) return false;
      owner = next;
      admission = createMaintenanceAdmission();
      draining = null;
      return true;
    } catch {
      terminal = true;
      return false;
    } finally { replacing = false; }
  }

  return Object.freeze({
    enable,
    middleware,
    rejectProtocol,
    rejectExpectation,
    get bootId() { return owner.bootId; },
    get inFlightCount() { return admission.inFlightCount; },
    get forwarding() { return enabled(); },
    pause(timeoutMs = 30_000) {
      if (terminal || !enabledOnce) return Promise.resolve(false);
      draining ??= admission.drain(timeoutMs).then(ok => { if (!ok) terminal = true; return ok && !terminal; });
      return draining;
    },
    resume,
    retire() {
      terminal = true;
      for (const abort of active) abort.abort();
    },
  });
}
