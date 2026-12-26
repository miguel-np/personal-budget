import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { parseMagicDnsOrigin } from '@personal-budget/app-config';
import { parseLocalAccessToken } from '@personal-budget/app-config/local-access';
import { localPreviewParts } from './local-preview.mjs';

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const isolated = process.env.PERSONAL_BUDGET_RUNTIME_MODE === 'isolated';
  const env = isolated ? {} : loadEnv(mode, root, ['APP_MAGICDNS_ORIGIN', 'APP_ACCESS_TOKEN']);
  const origin = parseMagicDnsOrigin(isolated ? '' : process.env.APP_MAGICDNS_ORIGIN ?? env.APP_MAGICDNS_ORIGIN);
  const token = parseLocalAccessToken(isolated ? '' : process.env.APP_ACCESS_TOKEN ?? env.APP_ACCESS_TOKEN, origin);
  const parts = localPreviewParts(origin, token);
  const proxy = {
    '/api': 'http://127.0.0.1:3000',
    '/health': 'http://127.0.0.1:3000',
    '/ready': 'http://127.0.0.1:3000',
  };

  return {
    plugins: [react(), ...parts.plugins],
    server: {
      host: '127.0.0.1', port: 5173, strictPort: true, allowedHosts: parts.allowedHosts, cors: false, proxy,
    },
    preview: { ...parts.preview, proxy },
  };
});
