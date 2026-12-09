/**
 * Process-local, fail-fast admission control for the HTTP API.
 *
 * The controller deliberately has no waiting queue: requests either reserve a
 * slot immediately or are rejected by the caller. A lease is idempotent so
 * multiple Fastify lifecycle events can safely converge on the same release.
 */
export class RequestAdmissionController {
  private inFlight = 0;
  private exclusive = false;
  private drainWaiter: (() => void) | null = null;

  public constructor(public readonly maxInFlight: number) {
    if (!Number.isSafeInteger(maxInFlight) || maxInFlight < 1 || maxInFlight > 128) {
      throw new RangeError('maxInFlight must be an integer between 1 and 128.');
    }
  }

  public get inFlightCount(): number {
    return this.inFlight;
  }

  public tryAcquire(): (() => void) | null {
    if (this.exclusive || this.inFlight >= this.maxInFlight) return null;

    this.inFlight += 1;
    let released = false;

    return () => {
      if (released) return;
      released = true;
      if (this.inFlight < 1) {
        throw new Error('Request admission lease invariant violated.');
      }
      this.inFlight -= 1;
      if (this.inFlight === 0 && this.drainWaiter) {
        const waiter = this.drainWaiter;
        this.drainWaiter = null;
        waiter();
      }
    };
  }

  /** Blocks new requests and resolves only after all previously admitted work has drained. */
  public async beginExclusive(): Promise<() => void> {
    if (this.exclusive) throw new Error('A budget context transition is already in progress.');
    this.exclusive = true;
    if (this.inFlight > 0) await new Promise<void>((resolveDrain) => { this.drainWaiter = resolveDrain; });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.exclusive = false;
    };
  }
}

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { validateRequestBoundary } from './request-boundary.js';

export interface RequestAdmissionOptions {
  readonly maxInFlight: number;
  readonly allowedOrigins: readonly string[];
  readonly port: number;
  readonly environment: 'development' | 'test' | 'production';
}

/** Register the global browser-boundary and process-capacity hooks. */
export function registerRequestAdmissionHooks(
  app: FastifyInstance,
  options: RequestAdmissionOptions,
): RequestAdmissionController {
  interface AdmissionLease {
    readonly release: () => void;
    handlerFinished: boolean;
    responseClosed: boolean;
  }

  const admission = new RequestAdmissionController(options.maxInFlight);
  const leases = new WeakMap<FastifyRequest, AdmissionLease>();
  const release = (request: FastifyRequest): void => {
    const lease = leases.get(request);
    if (!lease) return;
    leases.delete(request);
    lease.release();
  };
  const markHandlerFinished = (request: FastifyRequest): void => {
    const lease = leases.get(request);
    if (!lease) return;
    lease.handlerFinished = true;
    if (lease.responseClosed) release(request);
  };

  app.addHook('onRequest', async (request, reply) => {
    const boundary = validateRequestBoundary({
      method: request.method,
      headers: request.headers,
      rawHeaders: request.raw.rawHeaders,
      allowedOrigins: options.allowedOrigins,
      apiPort: request.raw.socket.localPort || options.port,
      environment: options.environment,
    });
    if (!boundary.allowed) {
      return reply.code(boundary.statusCode).send({
        error: { code: boundary.code, message: boundary.message },
      });
    }

    const pathname = request.url.split('?', 1)[0];
    if (pathname === '/health' || pathname === '/ready' || pathname === '/api/v1/budgets/active') return;

    const releaseLease = admission.tryAcquire();
    if (!releaseLease) {
      return reply.code(503).header('retry-after', '1').send({
        error: {
          code: 'API_OVERLOADED',
          message: 'El API local está ocupado. Espera un momento y vuelve a intentarlo.',
        },
      });
    }

    const lease: AdmissionLease = {
      release: releaseLease,
      handlerFinished: false,
      responseClosed: false,
    };
    leases.set(request, lease);

    // A client may disconnect after the complete body has been received while
    // the handler is still using the repository. Keep the slot until that work
    // settles; if it already settled, the response close can release it now.
    reply.raw.once('close', () => {
      if (reply.raw.writableFinished) return;
      lease.responseClosed = true;
      if (lease.handlerFinished) release(request);
    });

    // A request-body abort or socket timeout occurs before route execution.
    // It is safe to release immediately only while the body is incomplete.
    request.raw.once('close', () => {
      if (!request.raw.complete) release(request);
    });
  });

  // The route work and serialization are complete at onSend. If the client
  // disconnected earlier, release now; otherwise wait for onResponse below.
  app.addHook('onSend', async (request, _reply, payload) => {
    markHandlerFinished(request);
    return payload;
  });
  app.addHook('onError', async (request) => {
    markHandlerFinished(request);
  });
  app.addHook('onResponse', async (request) => release(request));
  app.addHook('onRequestAbort', async (request) => {
    if (!request.raw.complete) release(request);
  });
  app.addHook('onTimeout', async (request) => {
    if (!request.raw.complete) release(request);
  });
  return admission;
}
