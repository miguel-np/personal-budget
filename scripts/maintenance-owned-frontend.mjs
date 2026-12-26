import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import { parseMagicDnsOrigin } from '../packages/app-config/src/index.ts';
import { parseLocalAccessToken } from '../packages/app-config/src/local-access.ts';
import { localPreviewParts } from '../apps/web/local-preview.mjs';
import { createOwnedFrontendProxy } from './maintenance-frontend-proxy.mjs';

const defaultWebRoot = fileURLToPath(new URL('../apps/web', import.meta.url));
const loopbacks = new Set(['127.0.0.1', 'localhost', '[::1]']);

function validatedOrigins(origins, magicDnsOrigin) {
  if (!Array.isArray(origins) || !origins.length || origins.some(value => {
    try {
      const url = new URL(value);
      return url.origin !== value || !['http:', 'https:'].includes(url.protocol) ||
        (!loopbacks.has(url.hostname) && value !== magicDnsOrigin);
    } catch { return true; }
  })) throw new Error('Owned frontend origin configuration unavailable.');
  if (magicDnsOrigin && !origins.includes(magicDnsOrigin)) throw new Error('Owned frontend origin configuration unavailable.');
  return [...origins];
}

function securedFrontendPlugin(gateway) {
  return {
    name: 'personal-budget-owned-frontend',
    enforce: 'pre',
    configurePreviewServer(server) {
      server.middlewares.use(gateway.middleware);
      server.httpServer.on('upgrade', gateway.rejectProtocol);
      server.httpServer.on('connect', gateway.rejectProtocol);
      server.httpServer.on('checkContinue', gateway.rejectExpectation);
      server.httpServer.on('checkExpectation', gateway.rejectExpectation);
    },
  };
}

/** Internal programmatic preview; vite.config.ts and its legacy TCP proxy
 * are deliberately not loaded. The launcher must prove the owner separately
 * before calling this capability; every forwarded request proves the peer anew.
 */
export async function startOwnedFrontend(options) {
  const { frontendPort } = options;
  if (!Number.isSafeInteger(frontendPort) || frontendPort < 1 || frontendPort > 65535) throw new Error('Owned frontend port unavailable.');
  const origin = parseMagicDnsOrigin(options.magicDnsOrigin);
  const token = parseLocalAccessToken(options.localAccessToken, origin);
  const origins = validatedOrigins(options.allowedOrigins, origin);
  const gateway = createOwnedFrontendProxy({ ...options, allowedOrigins: origins, localAccessToken: token });
  const parts = localPreviewParts(origin, token, frontendPort);
  const config = {
    configFile: false, envFile: false,
    root: options.webRoot ?? defaultWebRoot, logLevel: 'silent',
    plugins: [securedFrontendPlugin(gateway), ...parts.plugins],
    server: { proxy: {} },
    preview: { ...parts.preview, proxy: {} },
  };
  let server;
  try {
    server = await preview(config);
    if (Object.keys(server.config.preview.proxy ?? {}).length || Object.keys(server.config.server.proxy ?? {}).length || !await gateway.enable()) {
      throw new Error('Owned frontend proxy configuration unavailable.');
    }
  } catch (error) {
    gateway.retire();
    await server?.close();
    throw error;
  }
  let closing;
  return Object.freeze({
    get bootId() { return gateway.bootId; },
    get inFlightCount() { return gateway.inFlightCount; },
    get forwarding() { return gateway.forwarding; },
    pause: gateway.pause,
    resume: gateway.resume,
    retire: gateway.retire,
    close() {
      gateway.retire();
      closing ??= server.close();
      return closing;
    },
  });
}
