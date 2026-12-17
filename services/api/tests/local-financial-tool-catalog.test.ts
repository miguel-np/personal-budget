import { calculateSummary } from '@personal-budget/finance-core';
import { describe, expect, it } from 'vitest';
import { localFinancialToolCatalog, projectLocalFinancialToolResult } from '../src/local-financial-tool-catalog.js';

const summaryTool = { id: 'financial.summary.observed', version: 1 } as const;
const period = {
  startDate: '2026-02-01', endDate: '2026-02-28', temporalStatus: 'ended', completeness: 'not_verified',
} as const;

const summary = {
  ...calculateSummary([], [], { ...period, currency: 'EUR' }),
  coverage: { period },
  accountScope: { accountIds: ['synthetic-private-account'] },
};

describe('internal financial tool catalog', () => {
  it('only declares one immutable, internal, read-only operation', () => {
    expect(localFinancialToolCatalog).toHaveLength(1);
    expect(Object.isFrozen(localFinancialToolCatalog)).toBe(true);
    expect(Object.isFrozen(localFinancialToolCatalog[0])).toBe(true);
    expect(localFinancialToolCatalog[0]).toMatchObject({
      ...summaryTool, operation: 'read-only', distribution: 'internal-only', maxEvidenceItems: 1,
    });
  });

  it.each([
    null, 'financial.summary.observed', { id: 'unknown', version: 1 },
    { ...summaryTool, version: 2 }, { ...summaryTool, accountId: 'other' },
    { ...summaryTool, startDate: '2026-01-01' }, { ...summaryTool, arguments: {} },
  ])('rejects invalid selection %j without touching the supplied summary', (selection) => {
    const unreadable = { ...summary, get coverage(): never { throw new Error('must not inspect result'); } };
    expect(projectLocalFinancialToolResult(selection, unreadable)).toEqual({ status: 'invalid-tool-selection' });
  });

  it('returns only the classified projection and keeps absent amounts absent', () => {
    const result = projectLocalFinancialToolResult(summaryTool, summary);
    expect(result).toMatchObject({
      status: 'ok', tool: summaryTool, evidence: {
        classification: 'financial', lineage: ['actual-budget', 'finance-core'], period, currency: 'EUR', unit: 'minor',
        amounts: { state: 'unavailable', reasons: ['no-observations'] },
      },
    });
    expect(JSON.stringify(result)).not.toContain('synthetic-private-account');
  });

  it('does not return amounts or metadata from a mismatched report period', () => {
    const wrongPeriod = { ...summary, coverage: { period: { ...period, endDate: '2026-03-01' } } };
    expect(projectLocalFinancialToolResult(summaryTool, wrongPeriod)).toEqual({ status: 'incoherent-evidence' });
  });
});
