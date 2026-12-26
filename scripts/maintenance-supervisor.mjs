const maxOperations = 128;
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function isReference(value) {
  return typeof value === 'object' && value !== null;
}

function readOperationId(message, kind) {
  if (!isReference(message) || ![Object.prototype, null].includes(Object.getPrototypeOf(message))) return null;
  const keys = Reflect.ownKeys(message);
  if (keys.length !== 3 || !['version', 'kind', 'operationId'].every((key) => keys.includes(key))) return null;
  const fields = Object.getOwnPropertyDescriptors(message);
  if (!Object.values(fields).every((field) => Object.hasOwn(field, 'value'))) return null;
  if (fields.version.value !== 1 || fields.kind.value !== kind ||
      typeof fields.operationId.value !== 'string' || !uuidV4.test(fields.operationId.value)) return null;
  return fields.operationId.value;
}

function matchesAck(proof, owner, kind, id) {
  return isReference(proof) && proof.owner === owner && readOperationId(proof.message, kind) === id;
}

function requirePositive(value) {
  if (value !== true) throw new Error('Unconfirmed maintenance stage.');
}

/**
 * Internal lifecycle contract for an approved owner. No listener, process spawn,
 * archive path, configuration or host command is exposed here. Dependencies
 * must come from the trusted launcher; their results are not IPC data.
 * The caller must implement durable recovery, authenticated admission and
 * actual process/port proof before enabling a real maintenance operation.
 */
export function createMaintenanceSupervisor(initialOwner, dependencies) {
  if (!isReference(initialOwner)) throw new TypeError('An owned channel reference is required.');
  let owner = initialOwner;
  let state = null;
  let operation = null;
  const seen = new Set();

  const update = (patch) => { state = Object.freeze({ ...state, ...patch }); };

  async function run(id, currentOwner) {
    let candidate = null;
    let completed = false;
    try {
      await dependencies.withLock(async () => {
        requirePositive(await dependencies.preflight());
        update({ phase: 'pausing' });
        requirePositive(await dependencies.pauseForwarding());
        update({ phase: 'draining' });
        if (!matchesAck(await dependencies.drain(id), currentOwner, 'backup-drained', id)) {
          throw new Error('Unconfirmed drain.');
        }
        update({ phase: 'stopping' });
        const closed = await dependencies.stopGracefully(id);
        if (!matchesAck(closed, currentOwner, 'backup-closed', id) || closed.exitCode !== 0 || closed.signal !== null) {
          throw new Error('Unconfirmed graceful shutdown.');
        }
        requirePositive(await dependencies.isApiPortRefused());
        update({ phase: 'archiving', archive: 'unknown' });
        requirePositive(await dependencies.archive());
        update({ phase: 'restarting', archive: 'verified' });
        requirePositive(await dependencies.verifyActualReady());
        candidate = await dependencies.restartOwnedApi();
        if (!isReference(candidate) || candidate === currentOwner) throw new Error('No new owned API channel.');
        requirePositive(await dependencies.verifyApiContextReady(candidate));
        completed = true;
      });
      if (!completed) throw new Error('Maintenance lock did not complete the lifecycle.');
      // Keep forwarding closed until the lock was released successfully. The
      // trusted gate must revalidate this specific owned child/context during
      // the handoff and stay closed if that verification fails.
      update({ phase: 'resuming' });
      requirePositive(await dependencies.resumeForwarding(candidate));
      owner = candidate;
      update({ phase: 'complete', runtime: 'available' });
    } catch {
      // The state remains terminal after any uncertainty; there is no replay
      // or fallback restart. Never expose a dependency exception to the client.
      update({ phase: 'failed', runtime: 'unknown' });
    }
  }

  return Object.freeze({
    receive(sender, message) {
      if (sender !== owner || operation !== null || state?.phase === 'failed' || seen.size >= maxOperations) return false;
      const id = readOperationId(message, 'backup');
      if (id === null || seen.has(id)) return false;
      seen.add(id);
      state = Object.freeze({ operationId: id, phase: 'locking', archive: 'not-started', runtime: 'unknown' });
      // Defer all work so the acceptance response is independent of shutdown.
      operation = Promise.resolve().then(() => run(id, sender)).finally(() => { operation = null; });
      return true;
    },
    status: () => state,
    settled: async () => { await operation; },
  });
}
