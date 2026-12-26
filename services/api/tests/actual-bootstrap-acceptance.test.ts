import { describe, expect, it } from 'vitest';
import { initializeFreshPassword, proveSyntheticBootstrap, type BootstrapRequest } from '../../../scripts/actual-bootstrap-proof.js';

const fresh = { status: 'ok', data: { bootstrapped: false, loginMethod: 'password', availableLoginMethods: [], multiuser: false } };
const ready = { status: 'ok', data: { bootstrapped: true, loginMethod: 'password', availableLoginMethods: [{ method: 'password', active: 1, displayName: 'Password' }], multiuser: false } };
const token = (value: string) => ({ status: 'ok', data: { token: value } });
const verified = { status: 'ok', data: { validated: true, loginMethod: 'password', permission: 'ADMIN', userId: '00000000-0000-4000-8000-000000000004', userName: '', displayName: '', prefs: {} } };
const logout = { status: 'ok', data: {} };
const rejected = { status: 'error', reason: 'already-bootstrapped' };
const positive = [
  { status: 200, body: fresh },
  { status: 200, body: token('00000000-0000-4000-8000-000000000001') },
  { status: 200, body: ready },
  { status: 200, body: verified },
  { status: 200, body: token('00000000-0000-4000-8000-000000000002') },
  { status: 200, body: verified },
  { status: 400, body: rejected },
  { status: 200, body: ready },
  { status: 200, body: token('00000000-0000-4000-8000-000000000003') },
  { status: 200, body: verified },
];

function fixture(responses: readonly Awaited<ReturnType<BootstrapRequest>>[] = positive) {
  const calls: Parameters<BootstrapRequest>[] = [];
  let index = 0;
  const request: BootstrapRequest = async (...args) => {
    calls.push(args);
    if (args[1] === '/logout') return { status: 200, body: logout };
    const response = responses[index++];
    if (!response) throw new Error('Unplanned request');
    return response;
  };
  return { calls, request };
}

describe('disposable Actual authentication bootstrap proof', () => {
  it('proves once, rejects distinct synthetic password, reauthenticates original same administrator, logs out', async () => {
    const f = fixture();
    await proveSyntheticBootstrap(f.request, 'original-synthetic-password', 'distinct-synthetic-password');
    expect(f.calls.filter(call => call[1] === '/bootstrap')).toEqual([
      ['POST', '/bootstrap', { password: 'original-synthetic-password' }],
      ['POST', '/bootstrap', { password: 'distinct-synthetic-password' }],
    ]);
    expect(f.calls.filter(call => call[1] === '/login')).toEqual([
      ['POST', '/login', { password: 'original-synthetic-password', loginMethod: 'password' }],
      ['POST', '/login', { password: 'original-synthetic-password', loginMethod: 'password' }],
    ]);
    expect(f.calls.filter(call => call[1] === '/logout')).toEqual([
      ['POST', '/logout', { token: '00000000-0000-4000-8000-000000000001' }],
      ['POST', '/logout', { token: '00000000-0000-4000-8000-000000000002' }],
      ['POST', '/logout', { token: '00000000-0000-4000-8000-000000000003' }],
    ]);
  });

  it.each([ready, { status: 'ok', data: { bootstrapped: false } }, { ...fresh, data: { ...fresh.data, multiuser: true } }])('does not POST when fresh status is not exact', async body => {
    const f = fixture([{ status: 200, body }]);
    await expect(proveSyntheticBootstrap(f.request, 'first', 'second')).rejects.toThrow();
    expect(f.calls).toEqual([['GET', '/needs-bootstrap']]);
  });

  it('does not retry or run negative test after uncertain initial bootstrap response', async () => {
    const f = fixture([{ status: 200, body: fresh }, { status: 502, body: {} }]);
    await expect(proveSyntheticBootstrap(f.request, 'first', 'second')).rejects.toThrow();
    expect(f.calls.filter(call => call[1] === '/bootstrap')).toHaveLength(1);
  });

  it('does not accept an unrelated 400 response as proof of the guard', async () => {
    const altered = positive.map((response, i) => i === 6 ? { status: 400, body: { status: 'error', reason: 'invalid-password' } } : response);
    const f = fixture(altered);
    await expect(proveSyntheticBootstrap(f.request, 'first', 'second')).rejects.toThrow('Second bootstrap was not rejected by the expected guard.');
    expect(f.calls.filter(call => call[1] === '/bootstrap')).toHaveLength(2);
  });

  it.each([
    { ...ready, data: { ...ready.data, availableLoginMethods: [{ method: 'password', displayName: 'Password', active: true }] } },
    { ...ready, data: { ...ready.data, availableLoginMethods: [{ method: 'password', displayName: 'Password', active: 0 }] } },
    { ...ready, data: { ...ready.data, multiuser: true } },
  ])('does not execute negative test after unverifiable post-bootstrap status %#', body => {
    const f = fixture(positive.map((response, i) => i === 2 ? { status: 200, body } : response));
    return expect(proveSyntheticBootstrap(f.request, 'first', 'second')).rejects.toThrow('Unexpected canonical bootstrap status.').then(() => {
      expect(f.calls.filter(call => call[1] === '/bootstrap')).toHaveLength(1);
      expect(f.calls.filter(call => call[1] === '/logout')).toHaveLength(1);
    });
  });

  it('does not accept a changed administrator after the rejected bootstrap', async () => {
    const alternate = { ...verified, data: { ...verified.data, userId: '00000000-0000-4000-8000-000000000009' } };
    const f = fixture(positive.map((response, i) => i === 9 ? { status: 200, body: alternate } : response));
    await expect(proveSyntheticBootstrap(f.request, 'first', 'second')).rejects.toThrow('Original synthetic administrator changed.');
    expect(f.calls.filter(call => call[1] === '/logout')).toHaveLength(3);
  });
});

describe('production fresh-only protocol', () => {
  it('uses exactly one bootstrap and verifies empty active inventory with original authenticated session', async () => {
    const f = fixture([...positive.slice(0, 6), { status: 200, body: { status: 'ok', data: [] } }]);
    await initializeFreshPassword(f.request, 'original-synthetic-password');
    expect(f.calls.filter(call => call[1] === '/bootstrap')).toHaveLength(1);
    expect(f.calls.filter(call => call[1] === '/sync/list-user-files')).toEqual([
      ['GET', '/sync/list-user-files', undefined, '00000000-0000-4000-8000-000000000002'],
    ]);
    expect(f.calls.filter(call => call[1] === '/logout')).toHaveLength(2);
  });

  it.each([{ status: 'ok', data: [{ fileId: 'unexpected' }] }, { status: 'ok', data: null }])('rejects unverifiable or nonempty inventory %#', async body => {
    const f = fixture([...positive.slice(0, 6), { status: 200, body }]);
    await expect(initializeFreshPassword(f.request, 'first')).rejects.toThrow('Fresh active budget inventory could not be verified.');
    expect(f.calls.filter(call => call[1] === '/bootstrap')).toHaveLength(1);
  });

  it('never retries after unknown bootstrap result', async () => {
    const f = fixture([{ status: 200, body: fresh }, { status: 502, body: {} }]);
    await expect(initializeFreshPassword(f.request, 'first')).rejects.toThrow();
    expect(f.calls.filter(call => call[1] === '/bootstrap')).toHaveLength(1);
  });
});
