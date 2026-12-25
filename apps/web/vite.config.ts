import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import { parseMagicDnsOrigin } from '@personal-budget/app-config';
import { acceptsLocalCredential, localAccessChallenge, parseLocalAccessToken } from '@personal-budget/app-config/local-access';

function localAccessPlugin(token: string): Plugin {
  const acceptsCredential = acceptsLocalCredential(token);
  const protect = (server: Pick<ViteDevServer, 'middlewares'>): void => {
    server.middlewares.use((request, response, next) => {
      const pathname = request.url?.split('?', 1)[0];
      if (pathname === '/health' || pathname === '/ready' || pathname?.startsWith('/api/') ||
          acceptsCredential(request.headers.authorization)) {
        next();
        return;
      }
      response.writeHead(401, {
        'WWW-Authenticate': localAccessChallenge,
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      response.end('Introduce la credencial de acceso a Personal Budget.');
    });
  };
  return { name: 'personal-budget-local-access', configureServer: protect, configurePreviewServer: protect };
}

const localSecurityHeaders = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "style-src-elem 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const isolated = process.env.PERSONAL_BUDGET_RUNTIME_MODE === 'isolated';
  const env = isolated ? {} : loadEnv(mode, root, ['APP_MAGICDNS_ORIGIN', 'APP_ACCESS_TOKEN']);
  const origin = parseMagicDnsOrigin(isolated ? '' : process.env.APP_MAGICDNS_ORIGIN ?? env.APP_MAGICDNS_ORIGIN);
  const token = parseLocalAccessToken(isolated ? '' : process.env.APP_ACCESS_TOKEN ?? env.APP_ACCESS_TOKEN, origin);
  const allowedHosts = ['127.0.0.1', 'localhost', ...(origin ? [new URL(origin).hostname] : [])];

  return {
  plugins: [react(), ...(token ? [localAccessPlugin(token)] : [])],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    allowedHosts,
    cors: false,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/health': 'http://127.0.0.1:3000',
      '/ready': 'http://127.0.0.1:3000',
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    allowedHosts,
    cors: false,
    headers: localSecurityHeaders,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/health': 'http://127.0.0.1:3000',
      '/ready': 'http://127.0.0.1:3000',
    },
  },
  };
});
