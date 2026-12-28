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
  private readonly transitionWaiters = new Set<() => void>();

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

  public async acquireAfterTransition(signal: AbortSignal, timeoutMs = 20_000): Promise<(() => void) | null> {
    if (!this.exclusive) return this.tryAcquire();
    if (signal.aborted || this.transitionWaiters.size >= this.maxInFlight) return null;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        this.transitionWaiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      this.transitionWaiters.add(finish);
      signal.addEventListener('abort', finish, { once: true });
    });
    return signal.aborted ? null : this.tryAcquire();
  }

  private endExclusive(): void {
    this.exclusive = false;
    for (const wake of this.transitionWaiters) wake();
  }

  /**
   * Blocks new requests until in-flight work drains. The bounded wait ensures
   * an abandoned operation cannot lock the local API indefinitely.
   */
  public async beginExclusive(timeoutMs = 20_000): Promise<() => void> {
    if (this.exclusive) throw new Error('A budget context transition is already in progress.');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
      throw new RangeError('Exclusive transition timeout must be between 1 and 120000 ms.');
    }
    this.exclusive = true;
    try {
      if (this.inFlight > 0) {
        await new Promise<void>((resolveDrain, rejectDrain) => {
          const timer = setTimeout(() => {
            if (this.drainWaiter === drained) this.drainWaiter = null;
            rejectDrain(new Error('Timed out waiting for admitted requests to finish before changing budget context.'));
          }, timeoutMs);
          const drained = () => {
            clearTimeout(timer);
            resolveDrain();
          };
          this.drainWaiter = drained;
        });
      }
    } catch (error) {
      this.endExclusive();
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.endExclusive();
    };
  }
}

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { acceptsLocalCredential, localAccessChallenge } from '@personal-budget/app-config/local-access';
import { validateRequestBoundary } from './request-boundary.js';

export interface RequestAdmissionOptions {
  readonly maxInFlight: number;
  readonly allowedOrigins: readonly string[];
  readonly port: number;
  readonly localAccessToken?: string;
  readonly environment: 'development' | 'test' | 'production';
  readonly installOuterAdmission?: (app: FastifyInstance) => void;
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
  const acceptsCredential = options.localAccessToken && acceptsLocalCredential(options.localAccessToken);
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
    if (pathname === '/health') return;
    if (acceptsCredential) {
      reply.header('cache-control', 'no-store');
      if (!acceptsCredential(request.headers.authorization)) {
        return reply.code(401).header('www-authenticate', localAccessChallenge).send({
          error: { code: 'AUTH_REQUIRED', message: 'Introduce la credencial de acceso a Personal Budget.' },
        });
      }
    }

  });

  // Trusted maintenance admission observes every authenticated request before
  // any ordinary capacity wait, including existing transition exemptions.
  options.installOuterAdmission?.(app);
  app.addHook('onRequest', async (request, reply) => {
    const pathname = request.url.split('?', 1)[0];
    if (pathname === '/health' || pathname === '/ready' || pathname === '/api/v1/setup' ||
        pathname === '/api/v1/budgets' || pathname === '/api/v1/budgets/active' || pathname === '/api/v1/budgets/preview' ||
        pathname === '/api/v1/budgets/additional' || pathname === '/api/v1/budgets/recovery' || pathname === '/api/v1/budgets/existing' || pathname === '/api/v1/budgets/existing/preview') return;

    const abort = new AbortController();
    const onClose = () => abort.abort();
    reply.raw.once('close', onClose);
    const releaseLease = await admission.acquireAfterTransition(abort.signal);
    reply.raw.removeListener('close', onClose);
    if (abort.signal.aborted) {
      releaseLease?.();
      return;
    }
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
