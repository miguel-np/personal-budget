import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '../tool-executors.mjs';

function apiResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('MCP API response boundaries', () => {
  it('rejects summaries and transaction responses with invalid shapes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => apiResponse({})));
    await expect(invoke('get_monthly_summary', { month: '2026-01' })).rejects.toThrow('Invalid summary.');

    vi.stubGlobal('fetch', vi.fn(async () => apiResponse({ not: 'an array' })));
    await expect(invoke('get_uncategorized_transactions', {
      startDate: '2026-01-01',
      endDate: '2026-01-31'
    })).rejects.toThrow('Invalid transactions.');
  });

  it('handles a successful response with no body as invalid JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null)));
    await expect(invoke('get_monthly_summary', { month: '2026-01' })).rejects.toThrow();
  });

  it('uses the shared native-currency recurring detector API and returns bounded scoped candidates', async () => {
    const candidate = {
      payee: 'Fallback merchant',
      accountId: 'account-a',
      categoryId: 'subscriptions',
      currencyCode: 'EUR',
      occurrenceCount: 3,
      estimatedIntervalDays: 30,
      estimatedFrequency: 'monthly',
      meanAbsoluteAmountMinor: 1000,
      amountDeviationPercent: 2,
      intervalDeviationPercent: 1,
      cadenceChanged: false,
      firstDate: '2026-01-01',
      lastDate: '2026-03-02',
      confidence: 'candidate_only',
      warnings: ['Historical pattern only; review before acting.']
    };
    const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      expect(String(request)).toContain('/api/v1/insights/recurring?');
      expect(String(request)).toContain('startDate=2026-01-01');
      expect(String(request)).toContain('endDate=2026-05-31');
      return new Response(JSON.stringify({
        data: [candidate, { ...candidate, payee: 'Second merchant', currencyCode: 'USD' }],
        sourceRecords: 135,
        accountScope: { label: 'Selected accounts' },
        notes: ['Native currencies remain separate.']
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await invoke('get_recurring_candidates', {
      startDate: '2026-01-01',
      endDate: '2026-05-31',
      limit: 1
    });

    expect(result).toMatchObject({
      sourceRecords: 135,
      sourceCandidates: 2,
      truncated: true,
      accountScopeLabel: 'Selected accounts',
      warnings: ['Native currencies remain separate.'],
      candidates: [{
        payee: 'Fallback merchant',
        accountId: 'account-a',
        categoryId: 'subscriptions',
        currencyCode: 'EUR',
        occurrenceCount: 3,
        estimatedIntervalDays: 30,
        confidence: 'candidate_only'
      }]
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed recurring-candidate API responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => apiResponse({ invalid: true })));
    await expect(invoke('get_recurring_candidates', {
      startDate: '2026-01-01', endDate: '2026-01-31'
    })).rejects.toThrow('Invalid recurring-candidates response.');
  });


  it('preserves safe defaults when optional findings, improvement and wealth fields are absent', async () => {
    vi.stubGlobal('fetch', vi.fn(async (request: RequestInfo | URL) => {
      const url = new URL(String(request));
      if (url.pathname.endsWith('/intelligence/findings')) {
        return apiResponse({ period: {}, currency: 'EUR', findings: [] });
      }
      if (url.pathname.endsWith('/budget-improvements')) {
        return apiResponse({
          asOfDate: '2026-01-31',
          currency: 'EUR',
          goal: null,
          baseline: {
            startDate: '2025-11-01',
            endDate: '2026-01-31',
            periodMonths: 3,
            monthlyIncomeMinor: 100,
            monthlyExpenseMinor: 80,
            monthlySavingsMinor: 20,
            savingsRatePercent: 20,
            transactionCount: 1,
            unconvertedTransactionCount: 0
          },
          proposals: [{
            categoryName: 'Comida',
            kind: 'reduce',
            suggestedReductionPercent: 5,
            observedMonthlyExpenseMinor: 80,
            estimatedMonthlySavingsMinor: 4,
            estimatedAnnualSavingsMinor: 48,
            confidence: 0.8,
            explanation: 'Synthetic fixture',
            evidence: [],
            assumptions: [],
            priorityRank: 1,
            priorityReason: 'synthetic'
          }],
          savingsGoals: [{
            name: 'Reserva',
            targetDate: '2027-01-01',
            targetAmountMinor: 100,
            initialAmountMinor: 0,
            monthlyContributionMinor: 10,
            currency: 'EUR',
            status: 'active',
            projection: null
          }]
        });
      }
      if (url.pathname.endsWith('/wealth/summary')) {
        return apiResponse({
          asOfDate: '2026-01-31',
          currency: 'EUR',
          status: 'complete',
          netWorthMinor: 100,
          actual: { assetsMinor: 100, liabilitiesMinor: 0 },
          external: { assetsMinor: 0, liabilitiesMinor: 0 },
          coverage: { includedActualAccounts: 1 }
        });
      }
      return apiResponse({}, 404);
    }));

    const findings = await invoke('get_financial_findings', {
      startDate: '2026-01-01',
      endDate: '2026-01-31'
    });
    expect(findings).toMatchObject({ accountScopeLabel: null, findings: [], warnings: [] });

    const improvements = await invoke('get_budget_improvement_context', {});
    expect(improvements).toMatchObject({
      proposals: [{ goalImpact: null }],
      savingsGoals: [{ projection: null, warnings: [] }],
      warnings: []
    });

    const wealth = await invoke('get_net_worth_summary', {});
    expect(wealth).toMatchObject({
      coverage: {
        unclassifiedAccountCount: 0,
        unconvertibleAccountCount: 0,
        staleAssetCount: 0,
        missingValuationCount: 0,
        excludedDuplicateOrOptOutCount: 0
      },
      warnings: []
    });
  });

  it('rejects incomplete cash-flow projection responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => apiResponse({ projection: null })));
    await expect(invoke('project_cash_flow', {})).rejects.toThrow('Invalid cash-flow projection response.');
  });
});

it('does not grant categories, accounts or arbitrary future fields via totals', async () => {
 const data = { startDate:'2026-01-01', endDate:'2026-01-31', currency:'EUR', incomeMinor:20, expenseMinor:10,
  savingsMinor:10, accountScope:{accountIds:['private']}, warnings:['private'], extension:'private',
  expensesByCategory:[{categoryName:'Food',amountMinor:10,categoryId:'private',note:'private'}] };
 vi.stubGlobal('fetch', vi.fn(async () => apiResponse(data)));
 const month = await invoke('get_monthly_summary',{month:'2026-01'});
 const periods = await invoke('compare_periods',{currentStartDate:data.startDate,currentEndDate:data.endDate,
  previousStartDate:'2025-12-01',previousEndDate:'2025-12-31'});
 expect(JSON.stringify([month,periods])).not.toMatch(/private|Food/);
 expect(month).toMatchObject({incomeMinor:20,warningCount:1});
 const categories = await invoke('get_spending_by_category',{startDate:data.startDate,endDate:data.endDate});
 expect(JSON.stringify(categories)).not.toContain('private');
 expect(categories).toMatchObject({expensesByCategory:[{categoryName:'Food',amountMinor:10}]});
});

it('compares observed zero only with both scopes and conversion coverage verified', async () => {
 const args = {currentStartDate:'2026-01-01',currentEndDate:'2026-01-31',
  previousStartDate:'2025-12-01',previousEndDate:'2025-12-31'};
 const summaries = {
  current:{startDate:args.currentStartDate,endDate:args.currentEndDate,currency:'EUR',
   incomeMinor:10,expenseMinor:0,savingsMinor:10,transactionCount:4,unconvertedTransactionCount:0,
   accountScope:{accountIds:['account-a','account-b']}},
  previous:{startDate:args.previousStartDate,endDate:args.previousEndDate,currency:'EUR',
   incomeMinor:20,expenseMinor:5,savingsMinor:15,transactionCount:2,unconvertedTransactionCount:0,
   accountScope:{accountIds:['account-b','account-a']}}
 };
 vi.stubGlobal('fetch', vi.fn(async (request: RequestInfo | URL) =>
  apiResponse(new URL(String(request)).searchParams.get('startDate') === args.currentStartDate
   ? summaries.current : summaries.previous)));
 await expect(invoke('compare_periods',args)).resolves.toMatchObject({delta:{incomeMinor:-10,expenseMinor:-5,savingsMinor:-5}});
 for (const fields of [
  {transactionCount:0}, {unconvertedTransactionCount:2}, {unconvertedTransactionCount:-1},
  {accountScope:{accountIds:['account-x','account-b']}}, {endDate:'2025-12-30'}
 ]) {
  const original = summaries.previous;
  summaries.previous = {...original,...fields};
  const result = await invoke('compare_periods',args);
  expect(result).toMatchObject({current:{expenseMinor:0,unconvertedTransactionCount:0},delta:null});
  expect(JSON.stringify(result)).not.toContain('account-a');
  summaries.previous = original;
 }
});
