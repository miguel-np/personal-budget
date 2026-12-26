import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ActualApiContract } from '@personal-budget/actual-adapter';
import { firstBudgetAcceptanceDiagnostics, syntheticFirstBudgetIntentEvidence } from '../../../scripts/first-budget-acceptance-diagnostics.js';

describe('synthetic first-budget failure diagnostics', () => {
  it('records only bounded inventory counts and identity comparison booleans', async () => {
    const name = 'Private synthetic name';
    const currency = 'EUR';
    const local = { id: 'private-local', cloudFileId: 'private-cloud', groupId: 'private-group', name };
    const remote = { fileId: local.cloudFileId, groupId: local.groupId, name, deleted: false, encryptKeyId: null };
    const api = {
      getBudgets: vi.fn(async () => [local, { ...local, state: 'remote' }]),
      getRemoteBudgets: vi.fn(async () => [remote]),
      getPreferences: vi.fn(async () => ({ defaultCurrencyCode: currency })),
    } as unknown as ActualApiContract;
    const diagnostic = firstBudgetAcceptanceDiagnostics(name, currency);
    const wrapped = diagnostic.observe(api);
    await expect(wrapped.getBudgets!()).resolves.toHaveLength(2);
    await expect(wrapped.getRemoteBudgets!()).resolves.toEqual([remote]);
    await expect(wrapped.getPreferences!()).resolves.toEqual({ defaultCurrencyCode: currency });
    const trace = diagnostic.snapshot();
    expect(trace).toContainEqual(expect.objectContaining({
      stage: 'remote-inventory', outcome: 'passed', evidence: expect.objectContaining({
        localCount: 1, echoCount: 1, remoteCount: 1, localCloudMatches: true, localGroupMatches: true,
        localNameMatches: true, remoteNameMatches: true, echoNameMatches: true,
      }),
    }));
    expect(trace).toContainEqual(expect.objectContaining({ stage: 'currency', outcome: 'passed', evidence: { matches: true } }));
    const encoded = JSON.stringify(trace);
    for (const privateValue of [name, currency, local.id, local.cloudFileId, local.groupId]) expect(encoded).not.toContain(privateValue);
  });

  it('preserves the original rejected operation and never logs raw error text or paths', async () => {
    const malicious = 'Private synthetic credential';
    const result = z.array(z.object({ fileId: z.uuid(), encryptKeyId: z.string() })).safeParse([{ fileId: malicious, encryptKeyId: null }]);
    if (result.success) throw new Error('Expected invalid fixture.');
    const getRemoteBudgets = vi.fn(async () => { throw result.error; });
    const api = { getRemoteBudgets } as unknown as ActualApiContract;
    const diagnostic = firstBudgetAcceptanceDiagnostics('name', 'EUR');
    await expect(diagnostic.observe(api).getRemoteBudgets!()).rejects.toBe(result.error);
    expect(getRemoteBudgets).toHaveBeenCalledOnce();
    expect(diagnostic.snapshot()).toContainEqual(expect.objectContaining({
      stage: 'remote-inventory', outcome: 'failed', evidence: expect.objectContaining({ schemaFailure: true, invalidFileId: true, invalidEncryption: true }),
    }));
    expect(JSON.stringify(diagnostic.snapshot())).not.toContain(malicious);
  });

  it('bounds retained events and does not repeat the underlying operation', async () => {
    const sync = vi.fn(async () => {});
    const diagnostic = firstBudgetAcceptanceDiagnostics('name', 'EUR');
    const api = diagnostic.observe({ sync } as unknown as ActualApiContract);
    for (let index = 0; index < 100; index += 1) await api.sync();
    expect(sync).toHaveBeenCalledTimes(100);
    expect(diagnostic.snapshot().length).toBeLessThanOrEqual(64);
  });
  it('reports only state and presence flags from a synthetic durable marker', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'pb-first-budget-diagnostics-')));
    const name = 'Sensitive synthetic name';
    const id = '00000000-0000-4000-8000-000000000001';
    try {
      expect(await syntheticFirstBudgetIntentEvidence(root)).toEqual({ status: 'none', remoteRecorded: false, keyRecorded: false });
      await writeFile(join(root, '.first-budget-creation.json'), JSON.stringify({
        version: 1, id, name, currency: 'EUR', status: 'pending', verifiedRemote: {
          cloudFileId: id, syncId: id, categoryDigest: 'a'.repeat(64),
        },
      }), { mode: 0o600 });
      const evidence = await syntheticFirstBudgetIntentEvidence(root);
      expect(evidence).toEqual({ status: 'pending', remoteRecorded: true, keyRecorded: false });
      expect(JSON.stringify(evidence)).not.toContain(id);
      expect(JSON.stringify(evidence)).not.toContain(name);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

});
