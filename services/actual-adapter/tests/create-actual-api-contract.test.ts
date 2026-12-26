import type * as ActualApiNamespace from '@actual-app/api';
import { describe, expect, it, vi } from 'vitest';
import { createActualApiContract } from '../src/create-actual-api-contract.js';

describe('Actual API contract factory', () => {
  it('copies read-only SDK exports before adding adapter-specific capabilities', async () => {
    const originalBudgetAllocations = vi.fn(async () => ({ data: [] }));
    const aqlQuery = vi.fn(async () => ({
      data: [{ category: 'food', amount: 1250 }],
    }));
    const query = vi.fn(() => ({
      filter: vi.fn(() => ({
        select: vi.fn(() => ({})),
      })),
    }));
    const init = vi.fn(async () => undefined);
    const namespace = Object.create(null) as Record<string, unknown>;

    Object.defineProperties(namespace, {
      getBudgetAllocations: { value: originalBudgetAllocations, enumerable: true },
      aqlQuery: { value: aqlQuery, enumerable: true },
      q: { value: query, enumerable: true },
      init: { value: init, enumerable: true },
    });

    const contract = createActualApiContract(namespace as unknown as typeof ActualApiNamespace);

    expect(contract.init).not.toBe(init);
    await contract.init({ dataDir: '/synthetic', serverURL: 'http://127.0.0.1:5006' });
    expect(init).toHaveBeenCalledOnce();
    expect(contract.getBudgetAllocations).not.toBe(originalBudgetAllocations);
    await expect(contract.getBudgetAllocations?.('2026-10')).resolves.toEqual([
      { categoryId: 'food', amountMinor: 1250 },
      { categoryId: 'food', amountMinor: 1250 },
    ]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(aqlQuery).toHaveBeenCalledTimes(2);
  });
  it('uses only the typed remote inventory handler and rejects its null/error response', async () => {
    const send = vi.fn(async (): Promise<unknown> => []);
    const init = vi.fn(async () => ({ send }));
    const shutdown = vi.fn(async () => {});
    const namespace = { init, shutdown } as unknown as typeof ActualApiNamespace;
    const contract = createActualApiContract(namespace);
    await contract.init({ dataDir: '/synthetic', serverURL: 'http://127.0.0.1:5006', password: 'synthetic-only' });
    await expect(contract.getRemoteBudgets!()).resolves.toEqual([]);
    expect(send).toHaveBeenCalledExactlyOnceWith('get-remote-files', undefined);
    send.mockResolvedValueOnce([{ fileId: '00000000-0000-4000-8000-000000000001', groupId: '00000000-0000-4000-8000-000000000002', name: 'Presupuesto', deleted: 0, encryptKeyId: null }]);
    await expect(contract.getRemoteBudgets!()).resolves.toMatchObject([{ deleted: false, name: 'Presupuesto' }]);
    send.mockResolvedValueOnce([{ name: 'Malformed', deleted: 0 }]);
    await expect(contract.getRemoteBudgets!()).rejects.toThrow();
    send.mockResolvedValueOnce(null);
    await expect(contract.getRemoteBudgets!()).rejects.toThrow();
    await contract.shutdown();
    await expect(contract.getRemoteBudgets!()).rejects.toThrow();
  });

  it('unloads the budget before SDK shutdown and skips shutdown if the unload is uncertain', async () => {
    const calls: string[] = [];
    const send = vi.fn(async () => { calls.push('close-budget'); return 'ok'; });
    const shutdown = vi.fn(async () => { calls.push('shutdown'); });
    const namespace = { init: vi.fn(async () => ({ send })), shutdown } as unknown as typeof ActualApiNamespace;
    const contract = createActualApiContract(namespace);
    const config = { dataDir: '/synthetic', serverURL: 'http://127.0.0.1:5006', password: 'synthetic-only' };
    await contract.init(config);
    await contract.shutdownWithoutBudgetSync!();
    expect(calls).toEqual(['close-budget', 'shutdown']);
    expect(send).toHaveBeenCalledExactlyOnceWith('close-budget', undefined);
    await contract.init(config);
    send.mockRejectedValueOnce(new Error('uncertain unload'));
    await expect(contract.shutdownWithoutBudgetSync!()).rejects.toThrow();
    expect(shutdown).toHaveBeenCalledOnce();
  });

  const status = { status: 'ok', data: { bootstrapped: true, loginMethod: 'password', multiuser: false, availableLoginMethods: [{ method: 'password', active: 1 }] } };
  const user = { offline: false, tokenExpired: false, loginMethod: 'password', permission: 'ADMIN', userId: '00000000-0000-4000-8000-000000000001' };
  const config = { dataDir: '/synthetic', serverURL: 'http://127.0.0.1:5006', password: 'synthetic-only' };
  function serverFixture(value: unknown = status, identity: unknown = user) {
    const fetchStatus = vi.fn(async () => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } }));
    const send = vi.fn(async () => identity);
    const namespace = { init: vi.fn(async () => ({ send })), shutdown: vi.fn(async () => {}) } as unknown as typeof ActualApiNamespace;
    const contract = createActualApiContract(namespace, fetchStatus);
    return { contract, fetchStatus, send };
  }

  it('requires explicit fixed local password bootstrap status and authenticated admin', async () => {
    const { contract, fetchStatus, send } = serverFixture();
    await contract.init(config);
    await expect(contract.verifySingleUserServer!()).resolves.toBeUndefined();
    expect(fetchStatus).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:5006/account/needs-bootstrap', expect.objectContaining({ method: 'GET', redirect: 'error', credentials: 'omit', headers: { accept: 'application/json' } }));
    expect(send).toHaveBeenCalledExactlyOnceWith('subscribe-get-user', undefined);
    await contract.shutdown();
    await expect(contract.verifySingleUserServer!()).rejects.toThrow();
    expect(fetchStatus).toHaveBeenCalledOnce();
  });

  it.each([
    { ...status, data: { ...status.data, multiuser: true } },
    { ...status, data: { ...status.data, multiuser: undefined } },
    { ...status, data: { ...status.data, bootstrapped: false } },
    { ...status, data: { ...status.data, loginMethod: 'openid' } },
    { ...status, data: { ...status.data, availableLoginMethods: [{ method: 'password', active: 1 }, { method: 'openid', active: 0 }] } },
    { ...status, data: { ...status.data, availableLoginMethods: [{ method: 'password', active: false }] } },
    { ...status, data: { ...status.data, availableLoginMethods: [{ method: 'password', active: true }] } },
    { ...status, data: { ...status.data, availableLoginMethods: [{ method: 'password', active: 0 }] } },
    { ...status, data: { ...status.data, availableLoginMethods: [{ method: 'password' }] } },
  ])('refuses unverified or non-single-user bootstrap status %#', async value => {
    const { contract, send } = serverFixture(value);
    await contract.init(config);
    await expect(contract.verifySingleUserServer!()).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { ...user, permission: 'BASIC' },
    { ...user, offline: true },
    { ...user, tokenExpired: true },
    { ...user, loginMethod: 'openid' },
    { ...user, userId: null },
  ])('refuses unverified or non-admin authenticated identity %#', async identity => {
    const { contract } = serverFixture(status, identity);
    await contract.init(config);
    await expect(contract.verifySingleUserServer!()).rejects.toThrow();
  });

  it('refuses a missing password, noncanonical server, failed request or unbounded response', async () => {
    const { contract, fetchStatus, send } = serverFixture();
    await contract.init({ dataDir: config.dataDir, serverURL: config.serverURL });
    await expect(contract.verifySingleUserServer!()).rejects.toThrow();
    await contract.init({ ...config, serverURL: 'https://example.invalid' });
    await expect(contract.verifySingleUserServer!()).rejects.toThrow();
    expect(fetchStatus).not.toHaveBeenCalled();
    await contract.init(config);
    fetchStatus.mockRejectedValueOnce(new Error('redirect denied'));
    await expect(contract.verifySingleUserServer!()).rejects.toThrow();
    fetchStatus.mockResolvedValueOnce(new Response('x'.repeat(8193), { headers: { 'content-type': 'application/json' } }));
    await expect(contract.verifySingleUserServer!()).rejects.toThrow();
    fetchStatus.mockResolvedValueOnce(new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } }));
    await expect(contract.verifySingleUserServer!()).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

});
