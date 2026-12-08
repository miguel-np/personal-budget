/**
 * Process-local, fail-fast admission control for the HTTP API.
 *
 * The controller deliberately has no waiting queue: requests either reserve a
 * slot immediately or are rejected by the caller. A lease is idempotent so
 * multiple Fastify lifecycle events can safely converge on the same release.
 */
export class RequestAdmissionController {
  private inFlight = 0;

  public constructor(public readonly maxInFlight: number) {
    if (!Number.isSafeInteger(maxInFlight) || maxInFlight < 1 || maxInFlight > 128) {
      throw new RangeError('maxInFlight must be an integer between 1 and 128.');
    }
  }

  public get inFlightCount(): number {
    return this.inFlight;
  }

  public tryAcquire(): (() => void) | null {
    if (this.inFlight >= this.maxInFlight) return null;

    this.inFlight += 1;
    let released = false;

    return () => {
      if (released) return;
      released = true;
      if (this.inFlight < 1) {
        throw new Error('Request admission lease invariant violated.');
      }
      this.inFlight -= 1;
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
): void {
  const admission = new RequestAdmissionController(options.maxInFlight);
  const leases = new WeakMap<FastifyRequest, () => void>();
  const release = (request: FastifyRequest): void => {
    const releaseLease = leases.get(request);
    if (!releaseLease) return;
    leases.delete(request);
    releaseLease();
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
    if (pathname === '/health' || pathname === '/ready') return;

    const releaseLease = admission.tryAcquire();
    if (!releaseLease) {
      return reply.code(503).header('retry-after', '1').send({
        error: {
          code: 'API_OVERLOADED',
          message: 'El API local está ocupado. Espera un momento y vuelve a intentarlo.',
        },
      });
    }
    leases.set(request, releaseLease);

    // Node's requestTimeout can close an incomplete IncomingMessage directly.
    // Fastify's onTimeout hook is for connectionTimeout, so also observe the
    // raw request close event. Never release here after a complete body: route
    // work may still be running and must continue to consume its admission slot.
    request.raw.once('close', () => {
      if (!request.raw.complete) release(request);
    });
  });

  // Keep the slot until the handler has settled and Fastify has completed its
  // reply. Incomplete bodies are released through abort/timeout/raw close hooks.
  app.addHook('onResponse', async (request) => release(request));
  app.addHook('onRequestAbort', async (request) => {
    if (!request.raw.complete) release(request);
  });
  app.addHook('onTimeout', async (request) => {
    if (!request.raw.complete) release(request);
  });
}
