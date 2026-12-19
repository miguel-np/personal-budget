import { describe, expect, it } from 'vitest';
import { assertSupportedTransition, parseActualImage, recoveryMode, resolveUpdateTarget } from '../../../scripts/update-policy.js';
import type { TestedTransition } from '../../../scripts/update-policy.js';

const transitions: readonly TestedTransition[] = [
  { from: '26.9.0', to: '26.10.0', status: 'verified', evidence: 'Synthetic upgrade acceptance workflow' },
  { from: '26.10.0', to: '26.11.0', status: 'verified', evidence: 'Synthetic Actual 26.11.0 acceptance' },
  { from: '26.11.0', to: '26.12.0', status: 'verified', evidence: 'Synthetic Actual 26.12.0 acceptance' },
];

const candidateTransitions: readonly TestedTransition[] = [
  { from: '26.12.0', to: '26.13.0', status: 'candidate', evidence: 'Synthetic acceptance required before production use' },
];

describe('Actual update target digest', () => {
  const tagged = 'actualbudget/actual-server:26.12.0';
  const digest = 'sha256:' + 'a'.repeat(64);
  const approved = { '26.12.0': digest };

  it('pins short references to the reviewed digest', () => {
    expect(resolveUpdateTarget(tagged, approved)).toBe(tagged + '@' + digest);
    expect(resolveUpdateTarget(tagged + '@' + digest, approved)).toBe(tagged + '@' + digest);
  });

  it('rejects unknown versions and digests', () => {
    expect(() => resolveUpdateTarget('actualbudget/actual-server:26.13.0', approved)).toThrow(/digest/);
    expect(() => resolveUpdateTarget(tagged + '@sha256:' + 'b'.repeat(64), approved)).toThrow(/digest/);
  });
});

describe('Actual safe-update policy', () => {
  it('accepts the official image repository with an exact semantic version tag', () => {
    expect(parseActualImage('actualbudget/actual-server:26.10.0')).toEqual({
      image: 'actualbudget/actual-server:26.10.0', version: '26.10.0',
    });
  });

  it('accepts an immutable SHA-256 digest alongside the semantic version', () => {
    const digest = 'a'.repeat(64);
    const image = 'actualbudget/actual-server:26.12.0@sha256:' + digest;
    expect(parseActualImage(image)).toEqual({
      image, version: '26.12.0', digest: 'sha256:' + digest,
    });
  });

  it.each([
    'actualbudget/actual-server:latest',
    'actualbudget/actual-server:26.10',
    'untrusted.example/actual-server:26.10.0',
    'actualbudget/actual-server:26.10.0@sha512:' + 'a'.repeat(128),
    'actualbudget/actual-server:26.10.0@sha256:' + 'a'.repeat(63),
    'actualbudget/actual-server:26.10.0@sha256:' + 'g'.repeat(64),
    'actualbudget/actual-server:26.10.0@sha256:' + 'a'.repeat(65),
  ])('rejects invalid image reference %s', (image) => {
    expect(() => parseActualImage(image)).toThrow(/official repository|SHA-256 digest/i);
  });

  it('rejects every transition that is not explicitly in the tested matrix', () => {
    expect(assertSupportedTransition('actualbudget/actual-server:26.9.0', 'actualbudget/actual-server:26.10.0', transitions))
      .toEqual({ current: '26.9.0', target: '26.10.0' });
    expect(assertSupportedTransition('actualbudget/actual-server:26.10.0', 'actualbudget/actual-server:26.11.0', transitions))
      .toEqual({ current: '26.10.0', target: '26.11.0' });
    expect(assertSupportedTransition('actualbudget/actual-server:26.11.0', 'actualbudget/actual-server:26.12.0', transitions))
      .toEqual({ current: '26.11.0', target: '26.12.0' });
    expect(() => assertSupportedTransition('actualbudget/actual-server:26.12.0', 'actualbudget/actual-server:26.13.0', transitions))
      .toThrow(/not in the tested compatibility matrix/i);
    expect(() => assertSupportedTransition('actualbudget/actual-server:26.10.0', 'actualbudget/actual-server:26.10.0', transitions))
      .toThrow(/already configured/i);
  });

  it('applies the tested transition matrix to semantic versions when references are digest-pinned', () => {
    const current = 'actualbudget/actual-server:26.10.0@sha256:' + 'b'.repeat(64);
    const target = 'actualbudget/actual-server:26.11.0@sha256:' + 'c'.repeat(64);
    expect(assertSupportedTransition(current, target, [{
      from: '26.10.0', to: '26.11.0', status: 'verified', evidence: 'Synthetic acceptance',
    }])).toEqual({ current: '26.10.0', target: '26.11.0' });
  });

  it('does not allow changing a digest without a semantic version transition', () => {
    const first = 'actualbudget/actual-server:26.10.0@sha256:' + 'b'.repeat(64);
    const second = 'actualbudget/actual-server:26.10.0@sha256:' + 'c'.repeat(64);
    expect(() => assertSupportedTransition(first, second, transitions)).toThrow(/already configured/i);
  });

  it('rejects candidate transitions by default and allows them only when explicitly opted in', () => {
    expect(() => assertSupportedTransition('actualbudget/actual-server:26.12.0', 'actualbudget/actual-server:26.13.0', candidateTransitions))
      .toThrow(/not in the tested compatibility matrix/i);
    expect(assertSupportedTransition('actualbudget/actual-server:26.12.0', 'actualbudget/actual-server:26.13.0', candidateTransitions, { allowCandidate: true }))
      .toEqual({ current: '26.12.0', target: '26.13.0' });
    expect(() => assertSupportedTransition('actualbudget/actual-server:26.11.0', 'actualbudget/actual-server:26.13.0', candidateTransitions, { allowCandidate: true }))
      .toThrow(/not in the tested compatibility matrix/i);
  });

  it('never attempts automatic old-image start after the new image may have touched data', () => {
    expect(recoveryMode('before-pull')).toBe('restart-previous');
    expect(recoveryMode('after-pull')).toBe('restart-previous');
    expect(recoveryMode('after-start')).toBe('stop-and-explicitly-restore');
  });
});
