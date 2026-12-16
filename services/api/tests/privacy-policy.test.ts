import { describe, expect, it } from 'vitest';
import {
  assertPrivacyPolicyAllows,
  evaluatePrivacyPolicy,
  PrivacyPolicyViolationError,
} from '../src/privacy-policy.js';
import type { PrivacySegment } from '../src/privacy-policy.js';

function segment(
  content: string,
  classification: PrivacySegment['classification'] = 'public',
  trust: PrivacySegment['trust'] = 'trusted',
): PrivacySegment {
  return { content, classification, trust, source: 'user-input' };
}

describe('provider-independent privacy policy', () => {
  it('allows explicitly public and synthetic context for remote providers', () => {
    const decision = evaluatePrivacyPolicy({
      destination: 'remote',
      purpose: 'public-product-explanation',
      segments: [
        segment('Describe the public features of a budgeting application.', 'public'),
        segment('Synthetic monthly expenses: 1200 EUR.', 'synthetic'),
      ],
    });
    expect(decision).toMatchObject({ allowed: true, segmentCount: 2, untrustedSegmentCount: 2 });
  });

  it.each([
    { label: 'personal', context: segment('Aggregate with names removed: monthly expenses and savings.', 'personal') },
    { label: 'financial', context: segment('Aggregate with names removed: monthly expenses and savings.', 'financial') },
    { label: 'unclassified', context: {
      content: 'Aggregate with names removed: monthly expenses and savings.',
      trust: 'untrusted' as const,
      source: 'user-input' as const,
    } },
  ])('blocks $label data from remote providers even after a caller claims it is transformed', ({ context }) => {
    const decision = evaluatePrivacyPolicy({
      destination: 'remote',
      purpose: 'financial-analysis',
      segments: [context],
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasons).toContain('remote_private_data');
  });

  it('treats a missing classification as private but permits it for local processing', () => {
    const decision = evaluatePrivacyPolicy({
      destination: 'local',
      purpose: 'local-financial-review',
      segments: [{ content: 'Local user-provided context.', trust: 'untrusted', source: 'user-input' }],
    });
    expect(decision.allowed).toBe(true);
    expect(decision.untrustedSegmentCount).toBe(1);
  });

  it.each(['finance-core', 'actual-budget', 'project-state', 'document-extraction', 'configuration', 'unknown'])(
    'blocks remote transmission when a private internal source is mislabeled public: %s',
    (source) => {
      const decision = evaluatePrivacyPolicy({
        destination: 'remote',
        purpose: 'public-question',
        segments: [{ content: 'No identifier present.', classification: 'public', trust: 'trusted', source: source as PrivacySegment['source'] }],
      });
      expect(decision.allowed).toBe(false);
      expect(decision.reasons).toContain('remote_private_data');
    },
  );

  it('blocks restricted content for both local and remote models', () => {
    for (const destination of ['local', 'remote'] as const) {
      const decision = evaluatePrivacyPolicy({
        destination,
        purpose: 'explanation',
        segments: [segment('A private credential is present.', 'restricted')],
      });
      expect(decision.allowed).toBe(false);
      expect(decision.reasons).toContain('restricted_content');
    }
  });

  it('detects credential patterns before local inference without echoing the secret', () => {
    const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
    expect(() => assertPrivacyPolicyAllows({
      destination: 'local',
      purpose: 'document-summary',
      segments: [segment(secret, 'personal', 'untrusted')],
    })).toThrow(PrivacyPolicyViolationError);
    try {
      assertPrivacyPolicyAllows({
        destination: 'local',
        purpose: 'document-summary',
        segments: [segment(secret, 'personal', 'untrusted')],
      });
    } catch (error) {
      expect(error).toBeInstanceOf(PrivacyPolicyViolationError);
      expect((error as Error).message).not.toContain(secret);
    }
  });

  it.each([
    'OPENAI_API_KEY=synthetic-secret-value-123456',
    'Authorization: Bearer synthetic-secret-value-123456',
    'Contact me at private.person@example.test',
    'The identifier is 12345678Z',
    'The account is ES91 2100 0418 4502 0005 1332',
    'The payment card is 4111 1111 1111 1111',
    'My phone number is +34 612 345 678',
  ])('blocks personal identifiers in content declared public: %s', (value) => {
    const decision = evaluatePrivacyPolicy({
      destination: 'remote',
      purpose: 'public-search',
      segments: [segment(value, 'public', 'untrusted')],
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasons).toContain('sensitive_pattern_detected');
  });

  it('keeps trust independent from confidentiality', () => {
    const decision = evaluatePrivacyPolicy({
      destination: 'remote',
      purpose: 'summarize-public-source',
      segments: [segment('Public source text with no personal identifiers.', 'public', 'untrusted')],
    });
    expect(decision.allowed).toBe(true);
    expect(decision.untrustedSegmentCount).toBe(1);
  });

  it('blocks explicit personal financial disclosures in a search query', () => {
    const decision = evaluatePrivacyPolicy({
      destination: 'remote',
      purpose: 'public-search',
      segments: [
        segment('Mis ingresos son 3200 EUR y mis gastos 2750 EUR.', 'public', 'untrusted'),
        segment('My income is $3,200 and my expenses are $2,750.', 'public', 'untrusted'),
        { content: 'Tengo una deuda de 12.000 y debo 350 al mes.', classification: 'public', trust: 'untrusted', source: 'user-input' },
        { content: 'I owe 20000 and pay 500 monthly.', classification: 'public', trust: 'untrusted', source: 'user-input' },
        { content: 'Mi cuenta bancaria está en Santander.', classification: 'public', trust: 'untrusted', source: 'user-input' },
        { content: 'My mortgage provider is my bank.', classification: 'public', trust: 'untrusted', source: 'user-input' },
        { content: 'Quiero revisar mi presupuesto personal.', classification: 'public', trust: 'untrusted', source: 'user-input' },
      ],
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasons).toContain('sensitive_pattern_detected');
  });

  it.each([
    { destination: 'unknown', purpose: 'explanation', segments: [segment('public text')] },
    { destination: 'remote', purpose: 'explanation', segments: [null] },
    { destination: 'remote', purpose: 'explanation', segments: [{ content: 'text', trust: 'untrusted', source: 'unregistered-source' }] },
    { destination: 'remote', purpose: ' '.repeat(2), segments: [segment('public text')] },
  ])('fails closed for malformed runtime policy input', (value) => {
    expect(evaluatePrivacyPolicy(value as unknown as Parameters<typeof evaluatePrivacyPolicy>[0]).allowed).toBe(false);
  });

  it('rejects empty or oversized context', () => {
    expect(evaluatePrivacyPolicy({
      destination: 'local', purpose: 'explanation', segments: [],
    }).reasons).toContain('invalid_context');
    expect(evaluatePrivacyPolicy({
      destination: 'local',
      purpose: 'explanation',
      segments: [segment('x'.repeat(32_001), 'financial')],
    }).reasons).toContain('context_too_large');
  });
});
