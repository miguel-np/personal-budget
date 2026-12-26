import { acceptsLocalCredential, localAccessChallenge } from '../../packages/app-config/src/local-access.ts';

function localAccessPlugin(token) {
  const acceptsCredential = acceptsLocalCredential(token);
  const protect = server => {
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

/** Common static/auth preview policy. Only the caller chooses its transport. */
export function localPreviewParts(origin, token, port = 4173) {
  const allowedHosts = ['127.0.0.1', 'localhost', ...(origin ? [new URL(origin).hostname] : [])];
  return {
    allowedHosts,
    plugins: token ? [localAccessPlugin(token)] : [],
    preview: {
      host: '127.0.0.1', port, strictPort: true, allowedHosts, cors: false,
      headers: { ...localSecurityHeaders },
    },
  };
}
