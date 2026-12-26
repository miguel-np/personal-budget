import { afterEach, expect, it, vi } from 'vitest';
import { beginManualReview, previewManualReview } from '../src/manual-import-review.js';

afterEach(() => vi.unstubAllGlobals());

it('tracks only the same account, records and budget context, and preserves pending reviews on rejection', async () => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  const first = await previewManualReview('context', 'account', []);
  const finish = beginManualReview(first);
  expect(() => beginManualReview(first)).toThrow(/cambió/u);
  expect((await previewManualReview('other', 'account', [])).previous).toBeNull();
  expect((await previewManualReview('context', 'other', [])).previous).toBeNull();
  const next = await previewManualReview('context', 'account', []);
  expect(next.previous).toBeTruthy();
  const reject = beginManualReview(next);
  finish(true);
  expect(values.size).toBe(1);
  reject(false);
  expect(values.get(next.key)).toBe(next.previous);
  beginManualReview(next)(true);
  expect(values.size).toBe(0);
});

it('flags unavailable browser storage for explicit review', async () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('unavailable'); } });
  expect((await previewManualReview('context', 'account', [])).previous).toBeUndefined();
});
