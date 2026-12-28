import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import { OpenAiResponsesProvider } from '../src/openai-provider.js';
import { accounts, cleanupTestApps, config, createRepository, createTestApp, temporaryDirectories, transactions } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

const payload = {
  provider: 'openai', model: 'demo-model', mode: 'custom',
  question: 'Analiza mis gastos', accountIds: ['account-1'],
  startDate: '2026-10-01', endDate: '2026-10-31', fields: ['amount'], offset: 0, limit: 1,
};
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}
type Phase = 'transactions' | 'provider-status' | 'terminal-accounts';

async function fixture(phase: Phase, query = payload, initialScope?: string[]) {
  let hold = false;
  let accountReads = 0;
  let providerSignal: AbortSignal | undefined;
  const began = deferred();
  const gate = deferred();
  async function pause() {
    hold = false;
    began.resolve();
    await gate.promise;
  }
  const wire = vi.fn<typeof fetch>(async () => Response.json({
    status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Sintético' }] }],
  }));
  const provider = new OpenAiResponsesProvider({
    apiKey: 'synthetic-only', model: 'demo-model', maxContextChars: 4000, timeoutMs: 2000,
  }, wire);
  const status = provider.status.bind(provider);
  vi.spyOn(provider, 'status').mockImplementation(async signal => {
    providerSignal = signal;
    if (hold && phase === 'provider-status') await pause();
    return status(signal);
  });
  const listAccounts = vi.fn(async () => {
    accountReads += 1;
    if (hold && phase === 'terminal-accounts' && accountReads === 3) await pause();
    return [...accounts, { ...accounts[0]!, id: 'account-2', name: 'Synthetic second account' }];
  });
  const listTransactions = vi.fn(async () => {
    if (hold && phase === 'transactions') await pause();
    return transactions;
  });
  const root = await mkdtemp(join(tmpdir(), 'pb-sharing-revocation-'));
  temporaryDirectories.push(root);
  const app = await createTestApp(createRepository({ listAccounts, listTransactions }),
    { ...config, actualDataDir: root, actualCacheDir: root, appStateDir: root }, undefined, new AiProviderRegistry([provider]));
  const post = (body: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/sharing', payload: body });
  const selectScope = (accountIds: string[]) => app.inject({
    method: 'PUT', url: '/api/v1/preferences/accounts', payload: { mode: 'selected', accountIds },
  });
  if (initialScope) expect((await selectScope(initialScope)).statusCode).toBe(200);
  const reviewed = await post(query);
  expect(reviewed.statusCode).toBe(200);
  expect(wire).not.toHaveBeenCalled();
  const review = reviewed.json();
  hold = true;
  const confirmation = { ...query, confirmed: true, confirmationId: review.confirmationId };
  return {
    app, wire, began, gate, review, confirmation, listAccounts, listTransactions, post, selectScope,
    invalidateScope: () => writeFile(join(root, 'account-scope-preferences.json'), '{'),
    obstructScopeWrite: async () => {
      const file=join(root,'account-scope-preferences.json');
      await mkdir(file);
      return ()=>rmdir(file);
    },
    providerSignal: () => providerSignal,
    send: () => post(confirmation),
    discard: () => app.inject({
      method: 'POST', url: '/api/v1/assistant/sharing/discard', payload: { confirmationId: review.confirmationId },
    }),
  };
}

it.each(['transactions', 'provider-status'] as const)('rejects a scope revoked during %s and requires an independent fresh review', async phase => {
  const f = await fixture(phase);
  const sending = f.send();
  try {
    await f.began.promise;
    const changed = await f.selectScope(['account-2']);
    expect(changed.statusCode).toBe(200);
    expect(changed.json().data.activeAccountIds).toEqual(['account-2']);
    expect(f.wire).not.toHaveBeenCalled();
    f.gate.resolve();
    expect((await sending).statusCode).toBe(409);
    expect(f.wire).not.toHaveBeenCalled();
    // Return to the original effective scope; the refused token must not revive.
    expect((await f.app.inject({ method: 'PUT', url: '/api/v1/preferences/accounts', payload: { mode: 'all', accountIds: [] } })).statusCode).toBe(200);
    expect((await f.send()).statusCode).toBe(409);
    expect(f.wire).not.toHaveBeenCalled();
    const fresh = await f.post(payload);
    expect(fresh.statusCode).toBe(200);
    const approved = { ...payload, confirmed: true, confirmationId: fresh.json().confirmationId };
    expect((await f.post(approved)).statusCode).toBe(200);
    expect((await f.post(approved)).statusCode).toBe(409);
    expect(f.wire).toHaveBeenCalledOnce();
    const [url, options] = f.wire.mock.calls[0]!;
    expect(url).toBe(fresh.json().destination);
    expect(JSON.parse(String(options?.body))).toEqual({
      input: fresh.json().input, instructions: fresh.json().instructions, model: payload.model,
      max_output_tokens: 512, stream: false, store: false,
    });
    expect(String(options?.body)).not.toMatch(/account-1|account-2|scopeIdentity/);
  } finally { f.gate.resolve(); await sending; }
});

it.each(['transactions', 'provider-status', 'terminal-accounts'] as const)('explicit discard while awaiting %s prevents transport and a replay', async phase => {
  const f = await fixture(phase);
  const sending = f.send();
  try {
    expect(await Promise.race([f.began.promise.then(() => 'waiting'), sending.then(() => 'sent')])).toBe('waiting');
    expect((await f.discard()).statusCode).toBe(204);
    f.gate.resolve();
    expect((await sending).statusCode).toBe(409);
    expect((await f.send()).statusCode).toBe(409);
    expect(f.wire).not.toHaveBeenCalled();
  } finally { f.gate.resolve(); await sending; }
});

it('reads the authoritative preference after the last account read and rejects a scope changed during it', async () => {
  const f = await fixture('terminal-accounts');
  const sending = f.send();
  try {
    expect(await Promise.race([f.began.promise.then(() => 'waiting'), sending.then(() => 'sent')])).toBe('waiting');
    expect((await f.selectScope(['account-2'])).statusCode).toBe(200);
    f.gate.resolve();
    expect((await sending).statusCode).toBe(409);
    expect(f.wire).not.toHaveBeenCalled();
  } finally { f.gate.resolve(); await sending; }
});

it('does not perform ledger or scope reads for manual sharing even when the scope changes during provider status', async () => {
  const query = { ...payload, mode: 'manual', question: 'Texto personal sintético' };
  const f = await fixture('provider-status', query);
  const sending = f.send();
  try {
    await f.began.promise;
    expect((await f.selectScope(['account-2'])).statusCode).toBe(200);
    f.listAccounts.mockClear();
    f.listTransactions.mockClear();
    f.gate.resolve();
    expect((await sending).statusCode).toBe(200);
    expect(f.wire).toHaveBeenCalledOnce();
    expect(f.listAccounts).not.toHaveBeenCalled();
    expect(f.listTransactions).not.toHaveBeenCalled();
  } finally { f.gate.resolve(); await sending; }
});

it('invalidates an authorization on real client disconnect during local provider status, without transmitting', async () => {
  const f = await fixture('provider-status');
  const base = await f.app.listen({ host: '127.0.0.1', port: 0 });
  const controller = new AbortController();
  const disconnected = fetch(base + '/api/v1/assistant/sharing', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(f.confirmation), signal: controller.signal,
  }).then(() => 'answered', error => error.name as string);
  try {
    await f.began.promise;
    controller.abort();
    expect(await disconnected).toBe('AbortError');
    await vi.waitFor(() => expect(f.providerSignal()?.aborted).toBe(true));
    // The closed request is still waiting in provider status; its token is already revoked.
    expect((await f.send()).statusCode).toBe(409);
    f.gate.resolve();
    expect(f.wire).not.toHaveBeenCalled();
  } finally { controller.abort(); f.gate.resolve(); await disconnected; }
});


it('fails closed if the terminal account preference cannot be read', async () => {
  const f = await fixture('terminal-accounts');
  const sending = f.send();
  try {
    expect(await Promise.race([f.began.promise.then(() => 'waiting'), sending.then(() => 'sent')])).toBe('waiting');
    await f.invalidateScope();
    f.gate.resolve();
    expect((await sending).statusCode).toBe(409);
    expect(f.wire).not.toHaveBeenCalled();
    expect((await f.app.inject({ method: 'PUT', url: '/api/v1/preferences/accounts', payload: { mode: 'all', accountIds: [] } })).statusCode).toBe(200);
    expect((await f.send()).statusCode).toBe(409);
    expect(f.wire).not.toHaveBeenCalled();
  } finally { f.gate.resolve(); await sending; }
});

it('allows an identically scoped review after the selected account order changes during the read', async () => {
  const f = await fixture('transactions', payload, ['account-1', 'account-2']);
  const sending = f.send();
  try {
    await f.began.promise;
    expect((await f.selectScope(['account-2', 'account-1'])).statusCode).toBe(200);
    f.gate.resolve();
    expect((await sending).statusCode).toBe(200);
    expect(f.wire).toHaveBeenCalledOnce();
  } finally { f.gate.resolve(); await sending; }
});

it('discarding one waiting authorization does not revoke a separate independent review', async () => {
  const f = await fixture('provider-status');
  const independent = await f.post(payload);
  expect(independent.statusCode).toBe(200);
  const sending = f.send();
  try {
    await f.began.promise;
    expect((await f.discard()).statusCode).toBe(204);
    f.gate.resolve();
    expect((await sending).statusCode).toBe(409);
    expect(f.wire).not.toHaveBeenCalled();
    const approved = { ...payload, confirmed: true, confirmationId: independent.json().confirmationId };
    expect((await f.post(approved)).statusCode).toBe(200);
    expect((await f.post(approved)).statusCode).toBe(409);
    expect(f.wire).toHaveBeenCalledOnce();
  } finally { f.gate.resolve(); await sending; }
});

it('requires a new review after account scope is revoked then restored while a confirmed send waits', async () => {
  const f = await fixture('provider-status');
  const sending = f.send();
  try {
    expect(await Promise.race([f.began.promise.then(() => 'waiting'), sending.then(() => 'sent')])).toBe('waiting');
    expect((await f.selectScope(['account-2'])).statusCode).toBe(200);
    expect((await f.app.inject({ method:'PUT', url:'/api/v1/preferences/accounts', payload:{mode:'all',accountIds:[]} })).statusCode).toBe(200);
    expect(f.wire).not.toHaveBeenCalled();
    f.gate.resolve();
    const response=await sending;
    expect({status:response.statusCode,wireCalls:f.wire.mock.calls.length}).toEqual({status:409,wireCalls:0});
  } finally {f.gate.resolve();await sending;}
});

it('rejects a reviewed token when the scope was restricted and restored before confirmation; a new review can send',async()=>{
  const f=await fixture('provider-status');
  try{
    expect((await f.selectScope(['account-2'])).statusCode).toBe(200);
    expect((await f.app.inject({method:'PUT',url:'/api/v1/preferences/accounts',payload:{mode:'all',accountIds:[]}})).statusCode).toBe(200);
    f.gate.resolve();expect((await f.send()).statusCode).toBe(409);expect(f.wire).not.toHaveBeenCalled();
    const reviewed=await f.post(payload);expect(reviewed.statusCode).toBe(200);
    expect((await f.post({...payload,confirmed:true,confirmationId:reviewed.json().confirmationId})).statusCode).toBe(200);
    expect(f.wire).toHaveBeenCalledOnce();
  }finally{f.gate.resolve();}
});

it('rejects scope ABA while collecting reviewed records before any provider transport',async()=>{
  const f=await fixture('transactions');
  const sending=f.send();
  try{
    await f.began.promise;
    expect((await f.selectScope(['account-2'])).statusCode).toBe(200);
    expect((await f.app.inject({method:'PUT',url:'/api/v1/preferences/accounts',payload:{mode:'all',accountIds:[]}})).statusCode).toBe(200);
    f.gate.resolve();expect((await sending).statusCode).toBe(409);expect(f.wire).not.toHaveBeenCalled();expect(f.providerSignal()).toBeUndefined();
  }finally{f.gate.resolve();await sending;}
});

it('resetting scope then restoring it does not revive an existing review',async()=>{
  const f=await fixture('provider-status',payload,['account-1','account-2']);
  const sending=f.send();
  try{
    await f.began.promise;
    expect((await f.app.inject({method:'POST',url:'/api/v1/preferences/reset',payload:{confirmation:'RESET_APP_PREFERENCES'}})).statusCode).toBe(200);
    expect((await f.selectScope(['account-1','account-2'])).statusCode).toBe(200);
    f.gate.resolve();expect((await sending).statusCode).toBe(409);expect(f.wire).not.toHaveBeenCalled();
  }finally{f.gate.resolve();await sending;}
});

it('rejected scope PUT does not revoke a valid review when no mutation begins',async()=>{
  const f=await fixture('provider-status');
  const sending=f.send();
  try{
    await f.began.promise;
    expect((await f.selectScope(['nonexistent-synthetic-account'])).statusCode).toBe(400);
    f.gate.resolve();expect((await sending).statusCode).toBe(200);expect(f.wire).toHaveBeenCalledOnce();
  }finally{f.gate.resolve();await sending;}
});

it('manual sharing remains independent of account scope ABA and ledger reads',async()=>{
  const f=await fixture('provider-status',{...payload,mode:'manual',question:'Texto sintético únicamente'});
  const sending=f.send();
  try{
    await f.began.promise;
    expect((await f.selectScope(['account-2'])).statusCode).toBe(200);
    expect((await f.app.inject({method:'PUT',url:'/api/v1/preferences/accounts',payload:{mode:'all',accountIds:[]}})).statusCode).toBe(200);
    f.listAccounts.mockClear();f.listTransactions.mockClear();f.gate.resolve();
    expect((await sending).statusCode).toBe(200);expect(f.wire).toHaveBeenCalledOnce();expect(f.listAccounts).not.toHaveBeenCalled();expect(f.listTransactions).not.toHaveBeenCalled();
  }finally{f.gate.resolve();await sending;}
});

it('an attempted scope change with uncertain failed write invalidates the review even after exact default scope returns',async()=>{
  const f=await fixture('provider-status');
  const sending=f.send();
  try{
    await f.began.promise;
    // The test owns this empty obstruction. The real atomic preference writer
    // fails instead of replacing it; then the original absent default returns.
    const clear=await f.obstructScopeWrite();
    try{expect((await f.selectScope(['account-2'])).statusCode).toBeGreaterThanOrEqual(400);}finally{await clear();}
    f.gate.resolve();expect((await sending).statusCode).toBe(409);expect(f.wire).not.toHaveBeenCalled();
  }finally{f.gate.resolve();await sending;}
});
