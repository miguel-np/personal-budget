import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActualApiContract } from '@personal-budget/actual-adapter';
import { withNativeRunImportPersistence } from '../../../scripts/first-budget-acceptance-sdk.js';

afterEach(() => vi.unstubAllEnvs());

function fixture(runImport = vi.fn(async (_name: string, callback: () => Promise<void>) => {
  expect(process.env.NODE_ENV).toBe('production');
  await callback();
})) {
  return { runImport, api: withNativeRunImportPersistence({ runImport } as unknown as ActualApiContract) };
}

describe('guarded synthetic SDK metadata persistence', () => {
  it('uses the normal pinned SDK persistence only for the existing runImport call', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    const { api, runImport } = fixture();
    const callback = vi.fn(async () => { expect(process.env.NODE_ENV).toBe('production'); });
    await expect(api.runImport!('Synthetic fixture', callback)).resolves.toBeUndefined();
    expect(process.env.NODE_ENV).toBe('test');
    expect(runImport).toHaveBeenCalledExactlyOnceWith('Synthetic fixture', callback);
    expect(callback).toHaveBeenCalledOnce();
  });

  it('restores the original test environment on rejection without retry or swallowing errors', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    const failure = new Error('Synthetic operation failed.');
    const { api, runImport } = fixture();
    await expect(api.runImport!('Synthetic fixture', async () => { throw failure; })).rejects.toBe(failure);
    expect(process.env.NODE_ENV).toBe('test');
    expect(runImport).toHaveBeenCalledOnce();
  });

  it('refuses non-test entry and overlapping or nested scoped operations', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const { api, runImport } = fixture();
    await expect(api.runImport!('Synthetic fixture', async () => {})).rejects.toThrow();
    expect(runImport).not.toHaveBeenCalled();
    expect(process.env.NODE_ENV).toBe('development');

    vi.stubEnv('NODE_ENV', 'test');
    const second = fixture();
    await api.runImport!('Synthetic fixture', async () => {
      await expect(second.api.runImport!('Synthetic fixture 2', async () => {})).rejects.toThrow();
      expect(process.env.NODE_ENV).toBe('production');
    });
    expect(second.runImport).not.toHaveBeenCalled();
    expect(process.env.NODE_ENV).toBe('test');
    await second.api.runImport!('Synthetic fixture 2', async () => {});
    expect(second.runImport).toHaveBeenCalledOnce();
    expect(process.env.NODE_ENV).toBe('test');
  });
});
