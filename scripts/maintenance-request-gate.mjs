const statusPath = '/api/v1/backups/maintenance-status';
const operationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const baseHeaders = Object.freeze({
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
});

const response = (statusCode, body, extraHeaders = {}) => ({
  kind: 'response', statusCode, headers: { ...baseHeaders, ...extraHeaders }, body,
});
const error = (statusCode, code, message, headers) => response(statusCode, { error: { code, message } }, headers);
const unavailable = () => error(503, 'MAINTENANCE_PENDING', 'La aplicación está en mantenimiento.');
const invalid = () => error(400, 'REQUEST_METADATA_INVALID', 'Los datos de la solicitud no son válidos.');

function rawHeaderCount(request, name) {
  let count = 0;
  for (let index = 0; index + 1 < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index].toLowerCase() === name) count++;
  }
  return count;
}

function isUpgrade(request) {
  return request.method === 'CONNECT' || request.headers.upgrade !== undefined ||
    String(request.headers.connection ?? '').split(',').some(value => value.trim().toLowerCase() === 'upgrade');
}

function hasStatusBody(request) {
  return request.headers['transfer-encoding'] !== undefined || request.headers.expect !== undefined ||
    rawHeaderCount(request, 'content-length') > 1 ||
    (request.headers['content-length'] !== undefined && request.headers['content-length'] !== '0');
}

function validStatus(value) {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== 4) return false;
  const fields = Object.getOwnPropertyDescriptors(value);
  if (!['operationId', 'phase', 'archive', 'runtime'].every(key => fields[key] && Object.hasOwn(fields[key], 'value'))) return false;
  if (typeof value.operationId !== 'string' || !operationIdPattern.test(value.operationId)) return false;
  if (value.phase === 'complete') return value.archive === 'verified' && value.runtime === 'available';
  if (value.runtime !== 'unknown') return false;
  if (value.phase === 'failed') return ['not-started', 'unknown', 'verified'].includes(value.archive);
  if (['locking', 'pausing', 'draining', 'stopping'].includes(value.phase)) return value.archive === 'not-started';
  if (value.phase === 'archiving') return value.archive === 'unknown';
  return ['restarting', 'resuming'].includes(value.phase) && value.archive === 'verified';
}

function validRestoreStatus(value) {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== 6) return false;
  const fields = Object.getOwnPropertyDescriptors(value);
  if (!['kind', 'operationId', 'phase', 'safetyArchive', 'restoredData', 'runtime'].every(key =>
    fields[key] && Object.hasOwn(fields[key], 'value'))) return false;
  const { kind, operationId } = value;
  if (kind !== 'restore-full' || typeof operationId !== 'string' || !operationIdPattern.test(operationId)) return false;
  return validRestoreTuple(value);
}

function validRestoreTuple({ phase, safetyArchive, restoredData, runtime }) {
  if (phase === 'complete') return safetyArchive === 'verified' && restoredData === 'installed_verified' &&
    (runtime === 'available' || runtime === 'selection_required');
  if (runtime !== 'unknown') return false;
  if (phase === 'failed') return safetyArchive === 'verified'
    ? ['not-started', 'unknown', 'installed_verified'].includes(restoredData)
    : ['not-started', 'unknown'].includes(safetyArchive) && restoredData === 'not-started';
  if (['locking', 'pausing', 'draining', 'stopping'].includes(phase)) return safetyArchive === 'not-started' && restoredData === 'not-started';
  if (phase === 'safety-archiving') return safetyArchive === 'unknown' && restoredData === 'not-started';
  if (phase === 'verifying-source') return safetyArchive === 'verified' && restoredData === 'not-started';
  if (phase === 'installing') return safetyArchive === 'verified' && restoredData === 'unknown';
  return ['restarting', 'resuming'].includes(phase) && safetyArchive === 'verified' && restoredData === 'installed_verified';
}

export function isMaintenanceStatus(value) { return value === null || validStatus(value) || validRestoreStatus(value); }

function statusResponse(readStatus) {
  const value = readStatus();
  if (value === null) return response(200, { data: null });
  if (validRestoreStatus(value)) return response(200, { data: {
    kind: value.kind, operationId: value.operationId, phase: value.phase,
    safetyArchive: value.safetyArchive, restoredData: value.restoredData, runtime: value.runtime,
  } });
  if (!validStatus(value)) return unavailable();
  return response(200, { data: {
    operationId: value.operationId, phase: value.phase, archive: value.archive, runtime: value.runtime,
  } });
}

function requireBoundaryConfiguration(options) {
  const port = options.frontendPort;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535 ||
      !Array.isArray(options.allowedOrigins) || typeof options.validateBoundary !== 'function' ||
      (options.acceptsCredential !== undefined && (typeof options.acceptsCredential !== 'function' ||
        typeof options.challenge !== 'string' || !options.challenge || /[\r\n]/u.test(options.challenge))) ||
      options.allowedOrigins.some(origin => {
        try {
          const parsed = new URL(origin);
          return !['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin ||
            (!localHosts.has(parsed.hostname) && typeof options.acceptsCredential !== 'function');
        } catch { return true; }
      })) throw new Error('Maintenance request boundary unavailable.');
}

/**
 * Internal dynamic-route classifier. The caller must supply the existing
 * browser request boundary and credential parser, and handle Upgrade/CONNECT
 * events before any forwarding. Static frontend serving is separate.
 */
export function createMaintenanceRequestGate(options) {
  requireBoundaryConfiguration(options);
  const allowedOrigins = [...options.allowedOrigins];
  return Object.freeze({
    inspect(request) {
      try {
        const boundary = options.validateBoundary({
          method: request.method, headers: request.headers, rawHeaders: request.rawHeaders,
          allowedOrigins, apiPort: options.frontendPort, environment: 'production',
        });
        if (!boundary.allowed) return error(boundary.statusCode, boundary.code, boundary.message);
        if (rawHeaderCount(request, 'authorization') > 1) return invalid();
        if (options.acceptsCredential && !options.acceptsCredential(request.headers.authorization)) {
          return error(401, 'AUTH_REQUIRED', 'Introduce la credencial de acceso a Personal Budget.',
            { 'WWW-Authenticate': options.challenge });
        }
        if (isUpgrade(request)) return unavailable();
        if (request.method === 'GET' && request.url === statusPath) {
          if (hasStatusBody(request)) return invalid();
          return statusResponse(options.readStatus);
        }
        if (options.mayForward() !== true) return unavailable();
        if (request.url.startsWith(statusPath) || options.allowedForwardRoute(request.method, request.url) !== true) {
          return error(404, 'ROUTE_NOT_FOUND', 'La sección no está disponible.');
        }
        return { kind: 'forward' };
      } catch {
        return unavailable();
      }
    },
  });
}
