import { describe, expect, it, vi } from 'vitest';
import { privacyGateway } from '../src/privacy-gateway.js';
import { PrivacyPolicyViolationError } from '../src/privacy-policy.js';

describe('Privacy Gateway egress authorization', () => {
  const publicQuery = {
    purpose: 'explicit-web-search',
    segments: [{ content: 'Public guidance about budgeting.', classification: 'public' as const, trust: 'untrusted' as const, source: 'user-input' as const }],
  };

  it('rejects remote egress without backend-issued authorization', () => {
    expect(() => privacyGateway.authorize({ destination: 'remote', ...publicQuery })).toThrow(PrivacyPolicyViolationError);
  });

  it('permits public queries with explicit web permission', () => {
    expect(privacyGateway.authorize({ destination: 'remote', authorization: 'explicit-web-query', ...publicQuery }).allowed).toBe(true);
  });

  it('does not let authorization override financial source lineage', () => {
    expect(() => privacyGateway.authorize({
      destination: 'remote',
      authorization: 'user-confirmed-public',
      purpose: 'public-general-assistant',
      segments: [{ content: 'An anonymized financial aggregate.', classification: 'public', trust: 'untrusted', source: 'user-input', derivedFrom: ['finance-core'] }],
    })).toThrow(PrivacyPolicyViolationError);
  });

  it('does not execute an external operation when authorization fails', async () => {
    const operation = vi.fn(async () => 'sent');
    await expect(privacyGateway.execute({ destination: 'remote', ...publicQuery }, operation)).rejects.toBeInstanceOf(PrivacyPolicyViolationError);
    expect(operation).not.toHaveBeenCalled();
  });

  it('rejects a segment assigned to a different task', () => {
    expect(() => privacyGateway.authorize({
      destination: 'remote',
      authorization: 'user-confirmed-public',
      purpose: 'public-general-assistant',
      segments: [{
        content: 'Public product question.',
        classification: 'public',
        trust: 'untrusted',
        source: 'user-input',
        purpose: 'unrelated-task',
      }],
    })).toThrow(PrivacyPolicyViolationError);
  });

  it('continues to block credentials for local providers', () => {
    expect(() => privacyGateway.authorize({
      destination: 'local',
      purpose: 'local-explanation',
      segments: [{ content: 'Authorization: Bearer synthetic-secret-token-value', classification: 'personal', trust: 'untrusted', source: 'user-input' }],
    })).toThrow(PrivacyPolicyViolationError);
  });
});

it('constrains financial authorizations to the reviewed message, purpose and provenance', () => {
  const segment = { purpose: 'reviewed-selection', task: 'reviewed-selection', classification: 'financial',
    content: 'Mis gastos', trust: 'untrusted', source: 'backend-derived', derivedFrom: ['user-input','actual-budget'] } as const;
  const approved = { destination: 'remote', authorization: 'confirmed-selection', purpose: 'reviewed-selection', segments: [segment] } as const;
  expect(privacyGateway.authorize(approved).allowed).toBe(true);
  for (const change of [
    {authorization:'user-confirmed-public'}, {purpose:'public-general-assistant'}, {segments:[segment, segment]},
    {segments:[{...segment, derivedFrom:['user-input','configuration']}]},
    {segments:[{...segment, content:'password=synthetic-secret'}]},
  ] as const) {
    expect(() => privacyGateway.authorize({ ...approved, ...change })).toThrow(PrivacyPolicyViolationError);
  }
});
