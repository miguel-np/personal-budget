import { describe, expect, it } from 'vitest';
import { stableDigest } from '../src/stable-digest.js';

describe('stableDigest', () => {
  it('generates a deterministic SHA-256 digest without exposing the source value', async () => {
    const source = JSON.stringify(['account-a', 'source', 'private-bank-operation-id']);
    const first = await stableDigest(source);
    expect(first).toBe(await stableDigest(source));
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toContain('private-bank-operation-id');
    expect(first).not.toBe(await stableDigest(JSON.stringify(['account-b', 'source', 'private-bank-operation-id'])));
  });
});
