import { describe, expect, it } from 'vitest';
import { issueLocalAnalysisPermission } from '../src/local-analysis-permission.js';

const scope = {
  origin: 'backend-effective-scope',
  destination: 'local',
  budgetKey: 'synthetic-budget-a',
  accountIds: ['account-a', 'account-b'],
  currency: 'EUR',
  startDate: '2026-02-01',
  endDate: '2026-02-28',
  scopeRevision: 'revision-a',
  purpose: 'spending-review',
  connectionId: 'local-a',
  modelId: 'synthetic-model',
};

const issue = { scope, tools: ['read-summary', 'read-categories'], lifetimeMs: 2000, maxReads: 2 };

describe('local analysis permission', () => {
  it('allows only the issued operations and charges the shared limit on successful reads', () => {
    const permission = issueLocalAnalysisPermission(issue, () => 10)!;
    const reordered = { ...scope, accountIds: ['account-b', 'account-a'] };
    expect(permission.consumeRead(reordered, 'read-summary')).toEqual({ allowed: true });
    expect(permission.consumeRead(reordered, 'not-assigned')).toEqual({ allowed: false, reason: 'tool-not-allowed' });
    expect(permission.consumeRead(reordered, 'read-categories')).toEqual({ allowed: true });
    expect(permission.consumeRead(reordered, 'read-summary')).toEqual({ allowed: false, reason: 'limit-reached' });
  });

  it.each([
    { destination: 'remote' }, { origin: 'unknown' }, { budgetKey: 'synthetic-budget-b' },
    { accountIds: ['account-a'] }, { accountIds: ['account-a', 'account-b', 'account-c'] },
    { currency: 'GBP' }, { startDate: '2026-01-01' }, { endDate: '2026-03-03' },
    { scopeRevision: 'revision-b' }, { purpose: 'other-purpose' },
    { connectionId: 'local-b' }, { modelId: 'other-model' }, { unrecognizedField: true },
  ])('invalidates the permission permanently when the effective scope changes: %j', (change) => {
    const permission = issueLocalAnalysisPermission(issue, () => 10)!;
    expect(permission.consumeRead({ ...scope, ...change }, 'read-summary')).toEqual({ allowed: false, reason: 'context-changed' });
    expect(permission.consumeRead(scope, 'read-summary')).toEqual({ allowed: false, reason: 'inactive' });
  });

  it.each([
    { accountIds: [] }, { accountIds: ['account-a', 'account-a'] }, { endDate: '2026-02-30' },
    { startDate: '2026-03-01' }, { modelId: ' ' }, { currency: '' }, { origin: 'unknown' },
  ])('refuses to issue a malformed scope: %j', (change) => {
    expect(issueLocalAnalysisPermission({ ...issue, scope: { ...scope, ...change } })).toBeUndefined();
  });

  it('checks time before every read and never revives after expiry or clock reversal', () => {
    let now = 10;
    const permission = issueLocalAnalysisPermission(issue, () => now)!;
    now = 2009;
    expect(permission.consumeRead(scope, 'read-summary')).toEqual({ allowed: true });
    now = 2010;
    expect(permission.consumeRead(scope, 'read-summary')).toEqual({ allowed: false, reason: 'inactive' });
    now = 10;
    expect(permission.consumeRead(scope, 'read-summary')).toEqual({ allowed: false, reason: 'inactive' });

    const other = issueLocalAnalysisPermission(issue, () => now)!;
    now = 9;
    expect(other.consumeRead(scope, 'read-summary')).toEqual({ allowed: false, reason: 'inactive' });
    expect(issueLocalAnalysisPermission(issue, () => Number.NaN)).toBeUndefined();
  });

  it('keeps the original snapshot isolated from caller mutations and supports explicit revocation', () => {
    const mutable = { ...scope, accountIds: [...scope.accountIds] };
    const tools = [...issue.tools];
    const permission = issueLocalAnalysisPermission({ ...issue, scope: mutable, tools }, () => 10)!;
    mutable.accountIds.push('account-c');
    tools.push('new-read');
    expect(permission.consumeRead(scope, 'new-read')).toEqual({ allowed: false, reason: 'tool-not-allowed' });
    expect(permission.consumeRead(scope, 'read-summary')).toEqual({ allowed: true });
    permission.revoke();
    expect(permission.consumeRead(scope, 'read-categories')).toEqual({ allowed: false, reason: 'inactive' });
    expect(JSON.stringify(permission)).toBe('{}');
  });

  it('rejects grants without explicit bounded limits or approved operation identifiers', () => {
    for (const change of [{ tools: [] }, { tools: [' '] }, { lifetimeMs: 0 }, { lifetimeMs: 600_001 }, { maxReads: 33 }]) {
      expect(issueLocalAnalysisPermission({ ...issue, ...change })).toBeUndefined();
    }
  });
});

describe('local asynchronous read permission', () => {
  function startRead(permission: NonNullable<ReturnType<typeof issueLocalAnalysisPermission>>) {
    const attempt = permission.beginRead(scope, 'read-summary');
    if (!attempt.allowed) throw new Error('Expected the synthetic read to start.');
    return attempt;
  }

  it('charges on start and allows completion once without charging again', () => {
    const permission = issueLocalAnalysisPermission({ ...issue, maxReads: 1 }, () => 10)!;
    expect(permission.beginRead(scope, 'unassigned')).toEqual({ allowed: false, reason: 'tool-not-allowed' });
    const read = startRead(permission);
    expect(permission.beginRead(scope, 'read-summary')).toEqual({ allowed: false, reason: 'limit-reached' });
    expect(read.finish({ ...scope, accountIds: ['account-b', 'account-a'] })).toEqual({ accepted: true });
    expect(read.finish(scope)).toEqual({ accepted: false, reason: 'already-finished' });
    expect(permission.consumeRead(scope, 'read-summary')).toEqual({ allowed: false, reason: 'limit-reached' });
  });

  it.each([
    { budgetKey: 'switched-budget' }, { accountIds: ['account-a'] }, { scopeRevision: 'next-revision' },
    { connectionId: 'other-connection' }, { modelId: 'another-model' }, { destination: 'remote' },
  ])('discards delayed results on an effective scope change: %j', (change) => {
    const permission = issueLocalAnalysisPermission(issue, () => 10)!;
    const read = startRead(permission);
    const parallel = startRead(permission);
    expect(read.finish({ ...scope, ...change })).toEqual({ accepted: false, reason: 'context-changed' });
    expect(parallel.finish(scope)).toEqual({ accepted: false, reason: 'inactive' });
    expect(permission.beginRead(scope, 'read-summary')).toEqual({ allowed: false, reason: 'inactive' });
  });

  it('discards delayed results after expiry, revocation or a backwards clock', () => {
    let now = 10;
    const expired = startRead(issueLocalAnalysisPermission(issue, () => now)!);
    now = 2010;
    expect(expired.finish(scope)).toEqual({ accepted: false, reason: 'inactive' });

    const permission = issueLocalAnalysisPermission(issue, () => now)!;
    const revoked = startRead(permission);
    permission.revoke();
    expect(revoked.finish(scope)).toEqual({ accepted: false, reason: 'inactive' });

    const reversed = startRead(issueLocalAnalysisPermission(issue, () => now)!);
    now -= 1;
    expect(reversed.finish(scope)).toEqual({ accepted: false, reason: 'inactive' });
  });
});
