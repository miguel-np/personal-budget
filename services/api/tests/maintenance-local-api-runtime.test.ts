import { randomBytes } from 'node:crypto';
import { createServer as createHttp, type Server as HttpServer } from 'node:http';
import { createServer as createHttps, type Server as HttpsServer } from 'node:https';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyServerOptions } from 'fastify';
import type * as ActualAdapterModule from '@personal-budget/actual-adapter';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMaintenanceAdmission, registerMaintenanceAdmissionHooks } from '../../../scripts/maintenance-admission.mjs';
import { connectVerifiedOwner, ownerServerTlsOptions } from '../../../scripts/maintenance-owner-transport.mjs';
import { createLocalApiRuntime } from '../src/local-api-runtime.js';
import { StatementDirectory } from '../src/statement-files.js';

const sdk = vi.hoisted(() => ({
  budgets: [
    { cloudFileId: 'synthetic-owned-file-a', syncId: 'synthetic-owned-sync-a', name: 'Synthetic A' },
    { cloudFileId: 'synthetic-owned-file-b', syncId: 'synthetic-owned-sync-b', name: 'Synthetic B' },
  ],
  holdInventory: undefined as (() => Promise<void>) | undefined,
  holdClose: undefined as (() => Promise<void>) | undefined,
  listAccounts: vi.fn(async () => [{ id: 'synthetic-account', name: 'Synthetic', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 12345 }]),
  events: [] as string[],
}));
vi.mock('@personal-budget/actual-adapter', async importOriginal => {
  const actual = await importOriginal<typeof ActualAdapterModule>();
  class SyntheticAdapter {
    readonly isConfigured: boolean;
    constructor(private readonly options: { budgetId?: string }) { this.isConfigured = Boolean(options.budgetId); }
    async listLocalBudgets() { await sdk.holdInventory?.(); return sdk.budgets; }
    async getSetupInfo() {
      const match = sdk.budgets.find(budget => budget.syncId === this.options.budgetId);
      return { activeBudgetName: match?.name ?? null, budgetNameAvailable: Boolean(match), actualDefaultCurrencyCode: 'EUR', serverVersion: '26.12.0', lastSuccessfulSyncAt: null };
    }
    async close() {
      if (this.options.budgetId) await sdk.holdClose?.();
      sdk.events.push('sdk:' + (this.options.budgetId ?? 'probe'));
    }
    listAccounts() { return sdk.listAccounts(); }
  }
  return { ...actual, ActualBudgetAdapter: SyntheticAdapter, createActualApiContract: vi.fn(() => ({})) };
});

const roots: string[] = [];
interface WireBody { readonly data: unknown; readonly error: { readonly code: string } }
interface BudgetChoice { readonly key: string }
interface InboxView { readonly folders: readonly { readonly id: string; readonly enabled: boolean }[] }
function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const token = 'a'.repeat(64), origin = 'http://127.0.0.1:4173';
const bearer = 'Bearer ' + token, basic = 'Basic ' + Buffer.from('budget:' + token).toString('base64');
async function approvedFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pb-owned-api-fixture-')));
  roots.push(root);
  const local = join(root, '.local'), hardened = join(local, 'hardened'), actual = join(hardened, 'actual-server-data');
  const folder = join(root, 'synthetic-inbox'), policy = join(root, 'infrastructure', 'actual');
  for (const dir of [local, hardened, actual, folder]) await mkdir(dir, { mode: 0o700 });
  await mkdir(policy, { recursive: true, mode: 0o700 });
  const imageId = 'sha256:' + 'b'.repeat(64), sourceCommit = 'c'.repeat(40);
  const reference = 'ghcr.io/miguel-np/personal-budget-actual@sha256:' + 'd'.repeat(64);
  await writeFile(join(policy, 'approved-runtime.json'), JSON.stringify({
    schemaVersion: 1, actualVersion: '26.12.0', reference, sourceCommit, platforms: { 'linux/amd64': { imageId } },
  }), { mode: 0o600 });
  await writeFile(join(hardened, '.prepared-runtime.json'), JSON.stringify({
    schemaVersion: 1, reference, sourceCommit, imageId, platform: 'linux/amd64', user: '1000:1000',
  }), { mode: 0o600 });
  await writeFile(join(actual, '.personal-budget-hardened-runtime'), 'personal-budget-actual:26.12.0-hardened\n', { mode: 0o600 });
  const environment = {
    PERSONAL_BUDGET_RUNTIME_MODE: 'approved', NODE_ENV: 'production', LOG_LEVEL: 'silent',
    ACTUAL_SERVER_URL: 'http://127.0.0.1:5006', ACTUAL_SERVER_DATA_DIR: './.local/hardened/actual-server-data',
    ACTUAL_DATA_DIR: './.local/hardened/actual-api', APP_STATE_DIR: './.local/hardened/app-state',
    ACTUAL_RUNTIME_PLATFORM: 'linux/amd64', ACTUAL_RUNTIME_USER: '1000:1000',
    APP_HOST: '127.0.0.1', APP_PORT: '3000', APP_ACCESS_TOKEN: token,
    APP_ALLOWED_ORIGINS: origin, STATEMENT_INBOX_FOLDERS: JSON.stringify([folder]),
    AI_ENABLED: 'false', WEB_SEARCH_ENABLED: 'false',
  };
  return { root, environment };
}
function configureHttp(server: HttpServer | HttpsServer, options: FastifyServerOptions) {
  server.keepAliveTimeout = options.keepAliveTimeout ?? 72_000;
  server.requestTimeout = options.requestTimeout ?? 0;
  server.setTimeout(options.connectionTimeout ?? 0);
  server.maxRequestsPerSocket = options.maxRequestsPerSocket ?? 0;
}

async function dualFixture() {
  const f = await approvedFixture(), key = randomBytes(32), outer = createMaintenanceAdmission();
  let privateServer: HttpsServer | undefined;
  const runtime = await createLocalApiRuntime(f.root, f.environment, {
    serverFactory: (handler, options) => {
      const direct = createHttp(handler);
      privateServer = createHttps(ownerServerTlsOptions(key), handler);
      configureHttp(direct, options); configureHttp(privateServer, options);
      return direct;
    },
    installOuterAdmission: instance => registerMaintenanceAdmissionHooks(instance, outer),
  });
  const directUrl = await runtime.app.listen({ host: '127.0.0.1', port: 0 });
  if (!privateServer) throw Error('Expected actual buildApp serverFactory to create the second listener');
  const secondary = privateServer as HttpsServer;
  for (const listener of runtime.app.server.listeners('clientError')) secondary.on('clientError', listener as Parameters<HttpsServer['on']>[1]);
  await new Promise<void>((resolve, reject) => {
    secondary.once('error', reject); secondary.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  const privatePort = (secondary.address() as AddressInfo).port;
  const direct = async (path: string, method = 'GET', body?: object, authorization = bearer) => {
    const response = await fetch(directUrl + path, { method, headers: { authorization,
      ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as WireBody };
  };
  async function privateRequest(path: string, method = 'GET', body?: object, authorization = basic, requestOrigin = origin) {
    // This test uses a real authenticated TLS connection to the same Fastify
    // handler. Parent socket transfer was demonstrated separately; no user port.
    const socket = await connectVerifiedOwner({ port: privatePort, key }, () => true);
    try {
      const json = body === undefined ? '' : JSON.stringify(body);
      const response = await new Promise<{ status: number; body: WireBody }>((resolve, reject) => {
        let bytes = Buffer.alloc(0);
        const timer = setTimeout(() => finish(Error('private fixture response timeout')), 8000);
        const onData = (chunk: Buffer) => {
          bytes = Buffer.concat([bytes, chunk]);
          const end = bytes.indexOf('\r\n\r\n');
          if (end < 0) return;
          const header = bytes.subarray(0, end).toString();
          const length = Number(/(?:^|\r\n)content-length: (\d+)/iu.exec(header)?.[1]);
          if (!Number.isSafeInteger(length) || bytes.length < end + 4 + length) return;
          const status = Number(/^HTTP\/1\.1 (\d+)/u.exec(header)?.[1]);
          finish(undefined, { status, body: JSON.parse(bytes.subarray(end + 4, end + 4 + length).toString()) as WireBody });
        };
        function finish(error?: Error, result?: { status: number; body: WireBody }) {
          clearTimeout(timer);
          socket.off('data', onData);
          socket.off('error', onError);
          if (error) reject(error); else resolve(result!);
        }
        const onError = () => finish(Error('private synthetic socket failed'));
        socket.on('data', onData); socket.once('error', onError);
        socket.write(method + ' ' + path + ' HTTP/1.1\r\nHost: ' + new URL(origin).host + '\r\nConnection: close\r\n' +
          (authorization ? 'Authorization: ' + authorization + '\r\n' : '') + 'Origin: ' + requestOrigin + '\r\n' +
          (body === undefined ? '' : 'Content-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(json) + '\r\n') + '\r\n' + json);
      });
      return response;
    } finally { socket.destroy(); }
  }
  let closePromise: Promise<void> | undefined;
  const close = () => closePromise ??= Promise.all([
    runtime.close(), new Promise<void>((resolve, reject) => secondary.close(error => error ? reject(error) : resolve())),
  ]).then(() => undefined);
  return { ...runtime, direct, privateRequest, outer, close, directUrl, privatePort };
}

afterEach(async () => {
  sdk.holdInventory = undefined; sdk.holdClose = undefined; sdk.listAccounts.mockClear(); sdk.events.length = 0;
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

describe.skipIf(process.platform !== 'linux')('approved internal actual API factory, same direct and PSK handler', () => {
  it('drains real exempt budget transition and ordinary request on both listeners, preserves auth and closes real inbox before SDK context', async () => {
    const f = await dualFixture();
    const transitionStarted = signal(), transitionRelease = signal();
    const accountStarted = signal(), accountRelease = signal();
    let pendingDrain: Promise<boolean> | undefined;
    const directoryClose = StatementDirectory.prototype.close;
    const closedDirectory = vi.spyOn(StatementDirectory.prototype, 'close').mockImplementation(async function(this: StatementDirectory) {
      await directoryClose.call(this); sdk.events.push('inbox-closed');
    });
    try {
      const listed = await f.direct('/api/v1/budgets');
      expect(listed.status).toBe(200);
      const [a, b] = listed.body.data as [BudgetChoice, BudgetChoice];
      expect((await f.direct('/api/v1/budgets/active', 'POST', { key: a.key })).status).toBe(200);
      expect((await f.privateRequest('/api/v1/accounts')).body).toEqual((await f.direct('/api/v1/accounts')).body);
      expect((await f.privateRequest('/api/v1/accounts', 'GET', undefined, 'Basic invalid')).status).toBe(401);
      expect((await f.privateRequest('/api/v1/accounts', 'GET', undefined, basic, 'https://foreign.invalid')).status).toBe(403);
      sdk.holdClose = async () => { transitionStarted.resolve(); await transitionRelease.promise; };
      // Actual budget transition is an ordinary admission exemption. The outer
      // gate must retain the work even though the direct handler awaits SDK close.
      const switching = f.direct('/api/v1/budgets/active', 'POST', { key: b.key });
      await transitionStarted.promise;
      sdk.listAccounts.mockImplementationOnce(async () => {
        accountStarted.resolve(); await accountRelease.promise;
        return [{ id: 'synthetic-account', name: 'Synthetic', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 12345 }];
      });
      const waiting = f.privateRequest('/api/v1/accounts'); // already admitted outer, waiting inner transition
      await vi.waitFor(() => expect(f.outer.inFlightCount).toBe(2));
      pendingDrain = f.outer.drain(8000);
      let drained = false; void pendingDrain.then(() => { drained = true; });
      for (const [path, method] of [['/health','GET'], ['/ready','GET'], ['/api/v1/setup','GET'], ['/api/v1/budgets','GET'],
        ['/api/v1/budgets/active','POST'], ['/api/v1/transactions/delete/commit','POST'], ['/api/v1/statement-inbox','GET']] as const) {
        const denied = await f.privateRequest(path, method, method === 'POST' ? {} : undefined);
        expect(denied.status, path).toBe(503);
        expect(denied.body.error.code).toBe('MAINTENANCE_PENDING');
      }
      expect(drained).toBe(false);
      transitionRelease.resolve();
      expect((await switching).status).toBe(200);
      await accountStarted.promise;
      expect(drained).toBe(false);
      accountRelease.resolve();
      expect((await waiting).status).toBe(200);
      expect(await pendingDrain).toBe(true);
      expect(f.outer.inFlightCount).toBe(0);
      expect(f.budgetContext.getActiveBudgetKey()).toBe(b.key);
      sdk.holdClose = undefined;
      // Real app onClose and SDK context close are exercised below; a second
      // fixture enables an actual inbox watcher before close.
      await f.close();
      expect(f.budgetContext.hasActiveBudget).toBe(false);
      expect(sdk.events.at(-1)).toBe('sdk:synthetic-owned-sync-b');
      expect(closedDirectory).not.toHaveBeenCalled(); // no folder enabled in this fixture
    } finally {
      transitionRelease.resolve(); accountRelease.resolve(); sdk.holdClose = undefined;
      await pendingDrain?.catch(() => undefined);
      await f.close();
    }
  }, 30000);

  it('closes a real authorized statement watcher and exact SDK context exactly once in shared shutdown', async () => {
    const f = await dualFixture();
    const directoryClose = StatementDirectory.prototype.close;
    const closedDirectory = vi.spyOn(StatementDirectory.prototype, 'close').mockImplementation(async function(this: StatementDirectory) {
      await directoryClose.call(this); sdk.events.push('inbox-closed');
    });
    try {
      const list = await f.direct('/api/v1/budgets');
      expect((await f.direct('/api/v1/budgets/active', 'POST', { key: (list.body.data as BudgetChoice[])[0]!.key })).status).toBe(200);
      const inbox = await f.privateRequest('/api/v1/statement-inbox');
      const id = (inbox.body.data as InboxView).folders[0]!.id;
      const enabled = await f.privateRequest('/api/v1/statement-inbox/folders/' + id + '/enable', 'POST', {});
      expect((enabled.body.data as InboxView).folders[0]!.enabled).toBe(true);
      expect(await f.outer.drain(1000)).toBe(true);
      const first = f.close(), second = f.close();
      await Promise.all([first, second]);
      expect(closedDirectory).toHaveBeenCalledTimes(1);
      expect(sdk.events.slice(-2)).toEqual(['inbox-closed', 'sdk:synthetic-owned-sync-a']);
      expect(f.budgetContext.getActiveBudgetKey()).toBeNull();
      expect(f.app.server.listening).toBe(false);
    } finally { await f.close(); }
  });

  it('rejects owned transport for the isolated launcher before any owned listener or SDK session', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'personal-budget-runtime-lifecycle-')));
    roots.push(root);
    for (const name of ['cache','state']) await mkdir(join(root,name), { mode: 0o700 });
    const isolated = {
      NODE_ENV: 'test', PERSONAL_BUDGET_RUNTIME_MODE: 'isolated', PERSONAL_BUDGET_ISOLATED_ROOT: root,
      ACTUAL_DATA_DIR: join(root,'cache'), APP_STATE_DIR: join(root,'state'),
      ACTUAL_SERVER_URL: 'http://127.0.0.1:9', APP_HOST: '127.0.0.1', APP_PORT: '3000',
    };
    const factory = vi.fn(() => createHttp());
    await expect(createLocalApiRuntime(root, isolated, { serverFactory: factory, installOuterAdmission: () => undefined })).rejects.toThrow(/approved launcher/);
    expect(factory).not.toHaveBeenCalled();
    expect(sdk.events).toEqual([]);
  });
});
