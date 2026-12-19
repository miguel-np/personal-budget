import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { preview, type PreviewServer } from 'vite';
import type { buildApp as BuildApp } from '../../services/api/src/app.js';
import type { loadConfig as LoadConfig } from '../../services/api/src/config.js';

async function startProtectedFrontend(apiUrl: string, token: string): Promise<PreviewServer> {
  const previous = process.env.APP_ACCESS_TOKEN;
  process.env.APP_ACCESS_TOKEN = token;
  try {
    return await preview({
      configFile: fileURLToPath(new URL('../../apps/web/vite.config.ts', import.meta.url)),
      root: fileURLToPath(new URL('../../apps/web/', import.meta.url)),
      preview: {
        host: '127.0.0.1', port: 0, strictPort: true,
        proxy: { '/api': apiUrl, '/health': apiUrl, '/ready': apiUrl },
      },
      logLevel: 'silent',
    });
  } finally {
    if (previous === undefined) delete process.env.APP_ACCESS_TOKEN;
    else process.env.APP_ACCESS_TOKEN = previous;
  }
}

test('an authorized browser opens the protected app and reads setup and accounts', async ({ browser }) => {
  // The browser job tests the compiled runtime; the types job does not build the API.
  const [{ buildApp }, { loadConfig }] = await Promise.all([
    import(new URL('../../services/api/dist/app.js', import.meta.url).href) as Promise<{ buildApp: typeof BuildApp }>,
    import(new URL('../../services/api/dist/config.js', import.meta.url).href) as Promise<{ loadConfig: typeof LoadConfig }>,
  ]);
  const directory = await mkdtemp(join(tmpdir(), 'personal-budget-browser-access-'));
  const token = randomBytes(32).toString('hex');
  const config = loadConfig({ APP_ACCESS_TOKEN: token });
  const allowedOrigins = [...config.allowedOrigins];
  const account = {
    id: 'synthetic-access-account', name: 'Cuenta sintética', currencyCode: 'EUR',
    closed: false, offBudget: false, currentBalanceMinor: 500,
  };
  const app = await buildApp({
    config: { ...config, allowedOrigins, actualDataDir: directory },
    repository: {
      isConfigured: true,
      listAccounts: async () => [account],
      listCategories: async () => [],
      listTransactions: async () => [],
    },
    logger: false,
  });
  let web: PreviewServer | undefined;
  try {
    const apiUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    web = await startProtectedFrontend(apiUrl, token);
    const address = web.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('No synthetic frontend port');
    const origin = 'http://127.0.0.1:' + address.port;
    allowedOrigins.push(origin);

    const context = await browser.newContext({ httpCredentials: { origin, username: 'budget', password: token } });
    try {
      const page = await context.newPage();
      const response = await page.goto(origin);
      expect(response?.status()).toBe(200);
      await expect(page.locator('#root')).toBeAttached();
      const result = await page.evaluate(async () => {
        const [setup, accounts] = await Promise.all([fetch('/api/v1/setup'), fetch('/api/v1/accounts')]);
        const body = await accounts.json() as { data?: { id: string }[] };
        return {
          setup: setup.status,
          accounts: accounts.status,
          id: body.data?.[0]?.id,
          cacheControl: accounts.headers.get('cache-control'),
        };
      });
      expect(result).toEqual({ setup: 200, accounts: 200, id: account.id, cacheControl: 'no-store' });
    } finally {
      await context.close();
    }
  } finally {
    await Promise.allSettled([
      app.close(),
      new Promise<void>((done) => { if (web) web.httpServer.close(() => done()); else done(); }),
    ]);
    await rm(directory, { recursive: true, force: true });
  }
});
