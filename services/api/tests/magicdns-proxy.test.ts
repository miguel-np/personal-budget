import { request } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { BudgetAccount, BudgetCategory, BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const token = 'a'.repeat(64);
const authorization = 'Basic ' + Buffer.from('budget:' + token).toString('base64');
const origin = 'https://budget.example-tailnet.ts.net';
const accounts: readonly BudgetAccount[] = [
  { id: 'account-1', name: 'Cuenta corriente', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 200_000 },
];
const categories: readonly BudgetCategory[] = [];
const transactions: readonly BudgetTransaction[] = [];
const openApps: Array<{ close: () => Promise<void> }> = [];
const temporaryDirectories: string[] = [];

function createRepository(): BudgetRepository {
  return {
    isConfigured: true,
    listAccounts: vi.fn(async () => accounts),
    listCategories: vi.fn(async () => categories),
    listTransactions: vi.fn(async () => transactions),
  };
}

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

describe('MagicDNS Vite proxy', () => {
  it('proxies the configured origin through development and preview without enabling CORS', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'magicdns-vite-'));
    temporaryDirectories.push(directory);
    await writeFile(join(directory, 'index.html'), '<!doctype html><title>Test</title>');
    const config = {
      ...loadConfig({ APP_MAGICDNS_ORIGIN: origin, APP_ACCESS_TOKEN: token }),
      actualDataDir: directory,
    };
    const app = await buildApp({ repository: createRepository(), config, logger: false });
    openApps.push(app);
    const apiUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { createServer: createViteServer, preview } = await import('vite');
    const direct = (url: string, credential?: string) => app.inject({
      url,
      headers: { host: `127.0.0.1:${config.port}`, ...(credential ? { authorization: credential } : {}) },
    });
    expect((await direct('/health')).statusCode).toBe(200);
    expect((await direct('/ready')).statusCode).toBe(401);
    expect((await direct('/api/v1/setup', 'Bearer invalid')).statusCode).toBe(401);
    expect((await direct('/api/v1/accounts', 'Bearer ' + token)).statusCode).toBe(200);
    vi.stubEnv('APP_MAGICDNS_ORIGIN', origin);
    vi.stubEnv('APP_ACCESS_TOKEN', token);
    const web = await createViteServer({
      configFile: resolve('apps/web/vite.config.ts'),
      root: resolve('apps/web'),
      server: { port: 0, proxy: { '/api': apiUrl, '/health': apiUrl, '/ready': apiUrl } },
      logLevel: 'silent',
    });
    let previewServer: Awaited<ReturnType<typeof preview>> | undefined;
    try {
      await web.listen();
      previewServer = await preview({
        configFile: resolve('apps/web/vite.config.ts'),
        root: resolve('apps/web'),
        build: { outDir: directory },
        preview: { port: 0, proxy: { '/api': apiUrl, '/health': apiUrl, '/ready': apiUrl } },
        logLevel: 'silent',
      });
      const send = (url: string, path: string, headers: Record<string, string>, payload?: string) => new Promise<{
        status: number | undefined; body: string; cors: string | undefined;
      }>((resolveResponse, reject) => {
        const outgoing = request(url + path, {
          method: payload === undefined ? 'GET' : 'PUT',
          headers: payload === undefined ? headers : { ...headers, 'content-type': 'application/json' },
        }, (response) => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => { body += chunk; });
          response.on('end', () => resolveResponse({
            status: response.statusCode, body, cors: response.headers['access-control-allow-origin'],
          }));
          response.on('error', reject);
        });
        outgoing.on('error', reject);
        outgoing.end(payload);
      });
      for (const server of [web.httpServer, previewServer.httpServer]) {
        const address = server?.address();
        if (!address || typeof address === 'string') throw new Error('Vite did not bind a TCP port.');
        const url = `http://127.0.0.1:${address.port}`;
        const headers = { host: 'budget.example-tailnet.ts.net', origin, 'sec-fetch-site': 'same-origin' };
        expect((await send(url, '/', headers)).status).toBe(401);
        expect((await send(url, '/api/v1/accounts', headers)).status).toBe(401);
        const authenticated = { ...headers, authorization };
        expect((await send(url, '/', authenticated)).status).toBe(200);
        const response = await send(url, '/api/v1/accounts', authenticated);
        expect(response.status).toBe(200);
        expect(JSON.parse(response.body).data).toMatchObject(accounts);
        expect(response.cors).toBeUndefined();
        const payload = JSON.stringify({ theme: 'dark', locale: 'es-ES' });
        expect((await send(url, '/api/v1/preferences/app', authenticated, payload)).status).toBe(200);
        expect((await send(url, '/', { host: 'other.example-tailnet.ts.net', authorization })).status).toBe(403);
        expect((await send(url, '/api/v1/preferences/app', { ...authenticated, origin: 'https://attacker.example' }, payload)).status).toBe(403);
      }
    } finally {
      await web.close();
      if (previewServer) {
        await new Promise<void>((resolveClose, reject) => {
          previewServer!.httpServer.close((error) => error ? reject(error) : resolveClose());
        });
      }
    }
  });
});
