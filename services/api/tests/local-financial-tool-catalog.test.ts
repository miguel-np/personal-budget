import { calculateSummary } from '@personal-budget/finance-core';
import { describe, expect, it } from 'vitest';
import { validateMetric, localFinancialToolCatalog, projectLocalFinancialToolResult } from '../src/local-financial-tool-catalog.js';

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
  it('declares eight immutable internal operations and validates output by operation', () => {
    expect(localFinancialToolCatalog).toHaveLength(8);
    expect(new Set(localFinancialToolCatalog.map(tool => tool.id)).size).toBe(8);
    for (const tool of localFinancialToolCatalog) {
      expect(tool.distribution).toBe('internal-only');
      expect(tool.operation).toBe('reduce-spending-10' === tool.key ? 'simulation' : 'read-only');
      expect(() => validateMetric(tool.key, { operation: tool.key, unavailable: ['no-observations'], sql: '' })).toThrow();
    }
    expect(() => validateMetric('spending', { operation: 'spending', expenseMinor: 1.5 })).toThrow();
    expect(() => validateMetric('spending', { operation: 'summary', expenseMinor: 1 })).toThrow();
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
