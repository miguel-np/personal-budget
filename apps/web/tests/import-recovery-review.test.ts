import { describe, expect, it } from 'vitest';
import { parseRecoveryPage, recoveryPeriodSupported, recoveryReviewScope } from '../src/import-recovery-review.js';

const context = 'a'.repeat(64);
const record = (date: string) => ({ date, amount: -1250, payee_name: 'Sintético', imported_id: 'synthetic-id' });
const scope = recoveryReviewScope('synthetic-account', undefined, [record('2026-10-12'), record('2026-10-01')], context)!;
const row = { id: 'synthetic-row', account: scope.accountId, date: '2026-10-05', amount: -1250, currencyCode: 'EUR' };
const response = { data: [row], accountScope: { accountIds: [scope.accountId] }, pagination: { offset: 0, limit: 20, total: 1, sortBy: 'date', order: 'desc' } };

describe('read-only recovery scope', () => {
  it('uses the exact submitted bounds and rejects malformed dates and contexts', () => {
    expect(scope).toMatchObject({ startDate: '2026-10-01', endDate: '2026-10-12', expectedMovementContext: context });
    expect(recoveryReviewScope(scope.accountId, undefined, [record('2026-02-30')], context)).toBeNull();
    expect(recoveryReviewScope(scope.accountId, undefined, [], context)).toBeNull();
    expect(recoveryReviewScope(scope.accountId, undefined, [record('2026-01-01')], 'invalid')).toBeNull();
    expect(recoveryPeriodSupported({ ...scope, startDate: '2010-01-01' })).toBe(false);
  });

  it('accepts only coherent pages including a genuinely empty query', () => {
    expect(parseRecoveryPage(response, scope, 0)).toEqual({ rows: [row], total: 1 });
    expect(parseRecoveryPage({ ...response, data: [], pagination: { ...response.pagination, total: 0 } }, scope, 0)).toEqual({ rows: [], total: 0 });
    expect(parseRecoveryPage({ ...response, pagination: { ...response.pagination, offset: 20, total: 21 } }, scope, 20)).toEqual({ rows: [row], total: 21 });
  });

  it.each([
    { ...response, accountScope: { accountIds: [scope.accountId, 'unexpected'] } },
    { ...response, data: [{ ...row, account: 'wrong' }] },
    { ...response, data: [{ ...row, date: '2026-10-13' }] },
    { ...response, data: [{ ...row, date: '2026-02-30' }] },
    { ...response, data: [{ ...row, amount: Number.MAX_SAFE_INTEGER + 1 }] },
    { ...response, data: [{ ...row, payee_name: { name: 'wrong' } }] },
    { ...response, data: [row, row], pagination: { ...response.pagination, total: 2 } },
    { ...response, pagination: { ...response.pagination, total: 2 } },
    { ...response, pagination: { ...response.pagination, total: -1 } },
    { ...response, pagination: { ...response.pagination, total: undefined } },
    { ...response, pagination: { ...response.pagination, offset: 1 } },
    { ...response, pagination: { ...response.pagination, limit: 200 } },
  ])('fails closed on malformed or mismatched response %#', result => {
    expect(parseRecoveryPage(result, scope, 0)).toBeNull();
  });
});
