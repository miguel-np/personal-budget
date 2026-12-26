const maxTracked = 256;

/** Separate outer gate, without exemptions for budget transitions or writes. */
export function createMaintenanceAdmission(initiallyFenced=false) {
  let state = initiallyFenced?'fenced':'open';
  let inFlight = 0;
  let finishDrain = null;
  return Object.freeze({
    get state() { return state; },
    get inFlightCount() { return inFlight; },
    tryAcquire() {
      if (state !== 'open' || inFlight >= maxTracked) return null;
      inFlight++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        inFlight--;
        if (inFlight === 0 && state === 'draining') finishDrain?.(true);
      };
    },
    admit() {
      if(state!=='fenced'||inFlight!==0)return false;
      state='open';return true;
    },
    async drain(timeoutMs) {
      if (state !== 'open'&&state!=='fenced') return false;
      state = 'draining';
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
        state = 'failed';
        return false;
      }
      if (inFlight === 0) { state = 'drained'; return true; }
      return new Promise(resolve => {
        const timer = setTimeout(() => finishDrain?.(false), timeoutMs);
        finishDrain = result => {
          clearTimeout(timer);
          finishDrain = null;
          state = result ? 'drained' : 'failed';
          resolve(result);
        };
      });
    },
  });
}

/**
 * Must be installed after the existing boundary/auth, before ordinary slot
 * admission and any work. Handler work and background tasks share the gate;
 * a disconnect after parsing does not imply a mutation has settled.
 */
export function registerMaintenanceAdmissionHooks(app, admission) {
  const leases = new WeakMap();
  const release = request => {
    const lease = leases.get(request);
    if (!lease) return;
    leases.delete(request);
    lease.release();
  };
  const settle = request => {
    const lease = leases.get(request);
    if (!lease) return;
    lease.settled = true;
    if (lease.disconnected) release(request);
  };
  const releaseIncomplete = request => {
    const lease = leases.get(request);
    if (lease && !lease.started && !request.raw.complete) release(request);
  };

  app.addHook('onRequest', async (request, reply) => {
    const acquired = admission.tryAcquire();
    if (!acquired) {
      const open = admission.state === 'open';
      return reply.code(503).header('cache-control', 'no-store').send({ error: {
        code: open ? 'API_OVERLOADED' : 'MAINTENANCE_PENDING',
        message: open ? 'El API local está ocupado.' : 'La aplicación está en mantenimiento.',
      } });
    }
    const lease = { release: acquired, started: false, settled: false, disconnected: false };
    leases.set(request, lease);
    request.raw.once('close', () => releaseIncomplete(request));
    reply.raw.once('close', () => {
      if (reply.raw.writableFinished) return;
      lease.disconnected = true;
      if (lease.settled) release(request);
      else releaseIncomplete(request);
    });
  });
  app.addHook('preHandler', async request => {
    const lease = leases.get(request);
    if (lease) lease.started = true;
  });
  app.addHook('onSend', async (request, _reply, payload) => { settle(request); return payload; });
  app.addHook('onError', async request => settle(request));
  app.addHook('onResponse', async request => release(request));
  app.addHook('onRequestAbort', async request => releaseIncomplete(request));
  app.addHook('onTimeout', async request => releaseIncomplete(request));
}
