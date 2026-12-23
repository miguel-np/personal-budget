import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMcpHandler, startMcpStdio, filterAuthorizedPrompts } from '../server.mjs';
import { isLoopbackApiUrl, isValidMcpTimeout, parseMcpAllowedTools } from '../runtime-config.mjs';

const ALL_TOOL_NAMES = [
 'get_monthly_summary', 'get_spending_by_category', 'compare_periods', 'get_yearly_overview',
 'get_uncategorized_transactions', 'get_recurring_candidates', 'simulate_budget_change',
 'get_financial_findings', 'get_budget_alerts', 'get_budget_improvement_context',
 'project_cash_flow', 'get_net_worth_summary'
];

const summary = { currency: 'EUR', startDate: '2026-10-01', endDate: '2026-10-31', incomeMinor: 300000, expenseMinor: 5734, savingsMinor: 294266, savingsRatePercent: 98.09, transactionCount: 4, excludedTransferCount: 0, expensesByCategory: [{ categoryName: 'Comida', amountMinor: 4500, transactionCount: 1 }], warnings: [] };
const transactions = [
 { id: 'synthetic-1', date: '2026-08-01', amount: -1000, account: 'Cuenta sintética', category: null, payee_name: 'Internet' },
 { id: 'synthetic-2', date: '2026-09-01', amount: -1050, account: 'Cuenta sintética', category: null, payee_name: 'Internet' },
 { id: 'synthetic-3', date: '2026-10-01', amount: -1020, account: 'Cuenta sintética', category: null, payee_name: 'Internet' }
];

const recurringCandidate = {
 payee: 'internet',
 accountId: 'account-1',
 categoryId: null,
 currencyCode: 'EUR',
 occurrenceCount: 3,
 estimatedIntervalDays: 30,
 estimatedFrequency: 'mensual',
 meanAbsoluteAmountMinor: 1020,
 amountDeviationPercent: 2.94,
 intervalDeviationPercent: 0,
 cadenceChanged: false,
 firstDate: '2026-08-01',
 lastDate: '2026-10-01',
 dates: ['2026-08-01', '2026-09-01', '2026-10-01'],
 confidence: 'candidate_only',
 signals: ['Tres cargos sintéticos con cadencia mensual.'],
 warnings: []
};

function response(data: unknown, status = 200, headers: Record<string, string> = {}) {
 return new Response(JSON.stringify({ data }), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function fixtureFetch() {
 return vi.fn(async (request: RequestInfo | URL) => {
  const url = new URL(String(request));
  if (url.pathname.endsWith('/reports/summary')) return response(summary);
  if (url.pathname.endsWith('/reports/yearly-totals')) return response({
   year: 2026, currency: 'EUR', months: Array.from({ length: 12 }, (_, index) => ({
    ...summary, startDate: new Date(Date.UTC(2026, index, 1)).toISOString().slice(0, 10),
    endDate: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10),
   })),
  });
  if (url.pathname.endsWith('/insights/recurring')) {
   return new Response(JSON.stringify({
    data: [recurringCandidate],
    sourceRecords: transactions.length,
    accountScope: { label: 'Todas las cuentas' },
    notes: ['Divisa nativa conservada; candidato no confirmado.']
   }), { headers: { 'content-type': 'application/json' } });
  }
  if (url.pathname.endsWith('/transactions')) return response(transactions);
  if (url.pathname.endsWith('/intelligence/findings')) return response({ period: {}, currency: 'EUR', accountScope: { label: 'Todas las cuentas' }, findings: [{ id: 'finding-1', type: 'spending', title: 'Hallazgo sintético', explanation: 'Explicación sintética', period: {}, currency: 'EUR', confidence: 0.9, priority: 'low', priorityReason: 'test', impactMinor: 100, metrics: {}, evidence: [], limitations: [], calculatedAt: '2026-10-31', reviewStatus: 'reviewed' }], warnings: [] });
  if (url.pathname.endsWith('/budget-alerts')) return response({ month: '2026-10', currency: 'EUR', alerts: [{ categoryName: 'Comida', metric: 'expense', threshold: 80, observedValue: 90, message: 'Alerta sintética', status: 'active' }], categories: [{ categoryName: 'Comida', budgetedMinor: 10000, spentMinor: 9000, availableMinor: 1000, state: 'warning' }], warnings: [] });
  if (url.pathname.endsWith('/budget-improvements')) return response({ asOfDate: '2026-10-31', currency: 'EUR', goal: null, baseline: { startDate: '2026-08-01', endDate: '2026-10-31', periodMonths: 3, monthlyIncomeMinor: 300000, monthlyExpenseMinor: 5734, monthlySavingsMinor: 294266, savingsRatePercent: 98.09, transactionCount: 4, unconvertedTransactionCount: 0 }, proposals: [{ categoryName: 'Comida', kind: 'reduce', suggestedReductionPercent: 10, observedMonthlyExpenseMinor: 4500, estimatedMonthlySavingsMinor: 450, estimatedAnnualSavingsMinor: 5400, confidence: 0.8, explanation: 'Estimación', evidence: [], assumptions: [], warnings: [], priorityRank: 1, priorityReason: 'synthetic', goalImpact: { goalName: 'Reserva', monthlyContributionGapMinor: 1000, estimatedGapCoveredMinor: 450, estimatedGapRemainingMinor: 550 } }], savingsGoals: [{ name: 'Reserva', targetDate: '2027-10-01', targetAmountMinor: 100000, initialAmountMinor: 0, monthlyContributionMinor: 10000, currency: 'EUR', status: 'active', projection: { projectedBalanceMinor: 10000, projectedProgressPercent: 10, requiredMonthlyContributionMinor: 9000, estimatedCompletionDate: '2027-09-01', achievableUnderCashFlow: true }, warnings: [] }], warnings: [] });
  if (url.pathname.endsWith('/cash-flow/project')) return response({ asOfDate: '2026-10-31', endDate: '2026-11-30', currency: 'EUR', openingBalanceMinor: 100000, unknownOpeningAccounts: [], projection: { openingBalanceMinor: 100000, endingBalanceMinor: 110000, minimumProjectedBalanceMinor: 90000, minimumBalanceDate: '2026-11-02', firstDeficitDate: null, reserveMinor: 20000, firstReserveBreachDate: null, totalInflowMinor: 20000, totalOutflowMinor: 10000, netChangeMinor: 10000, sourceTotals: {}, timeline: [{ date: '2026-11-01', netChangeMinor: 1000, totalInflowMinor: 2000, totalOutflowMinor: 1000, totalTransferInflowMinor: 0, totalTransferOutflowMinor: 0, projectedBalanceMinor: 101000, belowReserve: false }], assumptions: [], warnings: [] }, recurringCandidates: [{ id: 'rc_0123456789abcdef01234567', payee: 'Internet', occurrenceCount: 3, estimatedIntervalDays: 30, estimatedFrequency: 'monthly', meanAbsoluteAmountMinor: 1020, amountDeviationPercent: 2, nextDate: '2026-11-01', upcomingEventsCount: 1, warnings: [] }], warnings: [], notes: [] });
  if (url.pathname.endsWith('/wealth/summary')) return response({ asOfDate: '2026-10-31', currency: 'EUR', status: 'complete', netWorthMinor: 200000, actual: { assetsMinor: 250000, liabilitiesMinor: 50000 }, external: { assetsMinor: 0, liabilitiesMinor: 0 }, liquidity: { amountMinor: 100000 }, coverage: { includedActualAccounts: 2, unclassifiedAccountIds: [], unconvertibleAccountIds: [], staleAssetIds: [], missingValuationIds: [], excludedDuplicateOrOptOutIds: [] }, warnings: [] });
  return response({}, 404);
 });
}

function request(method: string, params: Record<string, unknown> = {}, id: number | string = 1) {
 return { jsonrpc: '2.0', id, method, params };
}

function asObject(value: unknown): Record<string, unknown> {
 if (typeof value !== 'object' || value === null || Array.isArray(value)) {
  throw new Error('Expected a JSON object response.');
 }
 return value as Record<string, unknown>;
}

function rpcResult(responseValue: unknown): Record<string, unknown> {
 return asObject(asObject(responseValue).result);
}

function firstContentText(responseValue: unknown): string {
 const content = rpcResult(responseValue).content;
 if (!Array.isArray(content)) throw new Error('Expected JSON-RPC text content.');
 const text = asObject(content[0]).text;
 return typeof text === 'string' ? text : '';
}

function promptTextFrom(responseValue: unknown): string {
 const messages = rpcResult(responseValue).messages;
 if (!Array.isArray(messages)) throw new Error('Expected prompt messages.');
 const content = asObject(messages[0]).content;
 const text = asObject(content).text;
 if (typeof text !== 'string') throw new Error('Expected prompt text.');
 return text;
}

async function callTool(
 session: ReturnType<typeof createMcpHandler>,
 name: string,
 args: Record<string, unknown> = {}
): Promise<unknown> {
 return session(request('tools/call', { name, arguments: args }));
}

let handler: ReturnType<typeof createMcpHandler>;
let fetchMock: ReturnType<typeof fixtureFetch>;
beforeEach(() => {
 handler = createMcpHandler({ allowedTools: ALL_TOOL_NAMES });
 fetchMock = fixtureFetch();
 vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('MCP runtime configuration', () => {
 it('accepts only loopback API URLs and bounded timeout values', () => {
  expect(isLoopbackApiUrl('http://127.0.0.1:3000')).toBe(true);
  expect(isLoopbackApiUrl('http://localhost:3000')).toBe(true);
  expect(isLoopbackApiUrl('https://[::1]:3000')).toBe(true);
  expect(isLoopbackApiUrl('https://example.com')).toBe(false);
  expect(isLoopbackApiUrl('http://127.0.0.1:3000/path')).toBe(true);
  expect(isValidMcpTimeout(100)).toBe(true);
  expect(isValidMcpTimeout(5000)).toBe(true);
  expect(isValidMcpTimeout(30000)).toBe(true);
  expect(isValidMcpTimeout(99)).toBe(false);
  expect(isValidMcpTimeout(30001)).toBe(false);
  expect(isValidMcpTimeout(Number.NaN)).toBe(false);
  expect(parseMcpAllowedTools(undefined, ALL_TOOL_NAMES)).toEqual({ valid: true, allowedTools: [] });
  expect(parseMcpAllowedTools('', ALL_TOOL_NAMES)).toEqual({ valid: true, allowedTools: [] });
  expect(parseMcpAllowedTools('get_monthly_summary,get_net_worth_summary', ALL_TOOL_NAMES)).toEqual({
   valid: true, allowedTools: ['get_monthly_summary', 'get_net_worth_summary']
  });
  expect(parseMcpAllowedTools('*', ALL_TOOL_NAMES).valid).toBe(false);
  expect(parseMcpAllowedTools('get_monthly_summary,unknown', ALL_TOOL_NAMES).valid).toBe(false);
  expect(parseMcpAllowedTools('get_monthly_summary,get_monthly_summary', ALL_TOOL_NAMES).valid).toBe(false);
  expect(parseMcpAllowedTools('get_monthly_summary,', ALL_TOOL_NAMES).valid).toBe(false);
 });
});

describe('MCP protocol logic coverage', () => {
 it('validates JSON-RPC requests and exposes discovery methods', async () => {
  expect(await handler(null)).toMatchObject({ error: { code: -32600 } });
  expect(await handler({ jsonrpc: '1.0', method: 'ping' })).toMatchObject({ error: { code: -32600 } });
  expect(await handler(request('initialize'))).toMatchObject({ result: { protocolVersion: '2024-11-05' } });
  expect(await handler(request('ping'))).toMatchObject({ result: {} });
  expect(await handler({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
  expect(rpcResult(await handler(request('tools/list'))).tools).toHaveLength(12);
  expect(rpcResult(await handler(request('prompts/list'))).prompts).toHaveLength(5);
  expect(await handler(request('unknown/method'))).toMatchObject({ error: { code: -32601 } });
 });


 it('fails closed for prompts without explicit non-empty tool requirements', () => {
  const candidates = [
   { name: 'approved_prompt' },
   { name: 'future_prompt_without_mapping' },
   { name: 'empty_requirement_prompt' },
  ];
  const requirements = new Map([
   ['approved_prompt', ['get_net_worth_summary']],
   ['empty_requirement_prompt', []],
  ]);
  const available = filterAuthorizedPrompts(
   candidates,
   requirements,
   new Set(['get_net_worth_summary']),
  );
  expect(available.map((prompt) => prompt.name)).toEqual(['approved_prompt']);
 });

 it('denies access by default and prevents direct invocation without a grant', async () => {
  const denied = createMcpHandler();
  expect(rpcResult(await denied(request('tools/list'))).tools).toEqual([]);
  expect(rpcResult(await denied(request('prompts/list'))).prompts).toEqual([]);
  const result = await denied(request('tools/call', { name: 'get_monthly_summary', arguments: { month: '2026-10' } }));
  expect(rpcResult(result).isError).toBe(true);
  expect(firstContentText(result)).toMatch(/not authorized/i);
  expect(await denied(request('prompts/get', { name: 'wealth_review', arguments: {} }))).toMatchObject({
   error: { code: -32602 }
  });
  expect(fetchMock).not.toHaveBeenCalled();
 });

 it('exposes prompts only when all their required tools are granted', async () => {
  const limited = createMcpHandler({ allowedTools: ['get_net_worth_summary'] });
  expect(rpcResult(await limited(request('tools/list'))).tools).toMatchObject([{ name: 'get_net_worth_summary' }]);
  expect(rpcResult(await limited(request('prompts/list'))).prompts).toMatchObject([{ name: 'wealth_review' }]);
  expect(rpcResult(await limited(request('prompts/list'))).prompts).toHaveLength(1);
  expect(await limited(request('prompts/get', {
   name: 'monthly_financial_review',
   arguments: { startDate: '2026-10-01', endDate: '2026-10-31', previousStartDate: '2026-09-01', previousEndDate: '2026-09-30' }
  }))).toMatchObject({ error: { code: -32602 } });
  expect(promptTextFrom(await limited(request('prompts/get', { name: 'wealth_review', arguments: {} })))).toContain('get_net_worth_summary');
 });

 it('builds all prompts and validates prompt arguments', async () => {
  const prompts: Array<[string, Record<string, unknown>]> = [
   ['monthly_financial_review', { startDate: '2026-10-01', endDate: '2026-10-31', previousStartDate: '2026-09-01', previousEndDate: '2026-09-30' }],
   ['budget_coaching', {}], ['cash_flow_review', {}],
   ['recurring_payment_audit', { startDate: '2026-08-01', endDate: '2026-10-31' }], ['wealth_review', {}]
  ];
  for (const [name, args] of prompts) {
   const result = await handler(request('prompts/get', { name, arguments: args }));
   expect(promptTextFrom(result).length).toBeGreaterThan(0);
  }
  expect(await handler(request('prompts/get', { name: 'unknown' }))).toMatchObject({ error: { code: -32602 } });
  expect(await handler(request('prompts/get', { name: 'monthly_financial_review', arguments: { startDate: '2026-99-01' } }))).toMatchObject({ error: { code: -32602 } });
 });

 it('executes every tool using synthetic API responses', async () => {
  const cases: Array<[string, Record<string, unknown>]> = [
   ['get_monthly_summary', { month: '2026-10' }],
   ['get_spending_by_category', { startDate: '2026-10-01', endDate: '2026-10-31' }],
   ['compare_periods', { currentStartDate: '2026-10-01', currentEndDate: '2026-10-31', previousStartDate: '2026-09-01', previousEndDate: '2026-09-30' }],
   ['get_yearly_overview', { year: 2026 }],
   ['get_uncategorized_transactions', { startDate: '2026-08-01', endDate: '2026-10-31' }],
   ['get_recurring_candidates', { startDate: '2026-08-01', endDate: '2026-10-31' }],
   ['simulate_budget_change', { startDate: '2026-10-01', endDate: '2026-10-31', categoryName: 'Comida', reductionPercent: 10 }],
   ['get_financial_findings', { startDate: '2026-10-01', endDate: '2026-10-31' }],
   ['get_budget_alerts', {}], ['get_budget_improvement_context', {}],
   ['project_cash_flow', {}], ['get_net_worth_summary', {}]
  ];
  const results = [];
  for (const [name, args] of cases) results.push(await callTool(handler, name, args));
  const failingTools = results.flatMap((result, index) => (
   rpcResult(result).isError === false ? [] : [cases[index]?.[0] ?? 'unknown']
  ));
  expect(failingTools, 'MCP tools returned errors: ' + failingTools.join(', ')).toEqual([]);
  expect(asObject(rpcResult(results[5]).structuredContent).candidates).toHaveLength(1);
  expect(asObject(rpcResult(results[6]).structuredContent).persisted).toBe(false);
  expect(asObject(asObject(rpcResult(results[10]).structuredContent).projection).timeline).toHaveLength(1);
  expect(fetchMock).toHaveBeenCalled();
 });

 it('rejects invalid arguments and fails closed for unknown tools', async () => {
  const invalid = await callTool(handler, 'get_spending_by_category', { startDate: '2026-99-01', endDate: '2026-10-31' });
  expect(rpcResult(invalid).isError).toBe(true);
  expect(firstContentText(invalid)).toMatch(/date/i);
  const extra = await callTool(handler, 'get_monthly_summary', { month: '2026-10', extra: true });
  expect(rpcResult(extra).isError).toBe(true);
  const unknown = await callTool(handler, 'run_shell', { command: 'whoami' });
  expect(firstContentText(unknown)).toMatch(/unknown tool/i);
 });

 it('sanitizes API failures and enforces response byte limits', async () => {
  const scenarios = [
   () => new Response('unavailable', { status: 503 }),
   () => new Response('not-json'),
   () => new Response('x'.repeat(70000), { headers: { 'content-length': '70000' } }),
   () => new Response('x'.repeat(70000))
  ];
  for (const makeResponse of scenarios) {
   vi.stubGlobal('fetch', vi.fn(async () => makeResponse()));
   const result = await callTool(handler, 'get_monthly_summary', { month: '2026-10' });
   expect(rpcResult(result).isError).toBe(true);
   expect(JSON.stringify(result)).not.toContain('unavailable');
  }
 });

 it('enforces the per-session tool-call limit', async () => {
  let result: unknown;
  for (let index = 0; index < 25; index += 1) result = await callTool(handler, 'not-allowed');
  expect(firstContentText(result)).toMatch(/limit/i);
 });

 it('serves stdio requests and rejects malformed and oversized lines', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const reader = createInterface({ input: output, crlfDelay: Infinity });
  const server = startMcpStdio({ inputStream: input, outputStream: output });
  const malformed = once(reader, 'line');
  input.write('not-json\n');
  expect(JSON.parse((await malformed)[0])).toMatchObject({ error: { code: -32700 } });
  const ping = once(reader, 'line');
  input.write(JSON.stringify(request('ping')) + '\n');
  expect(JSON.parse((await ping)[0])).toMatchObject({ result: {} });
  const oversized = once(reader, 'line');
  input.write('x'.repeat(8193) + '\n');
  expect(JSON.parse((await oversized)[0])).toMatchObject({ error: { code: -32600 } });
  server?.close();
  reader.close();
  input.destroy();
  output.destroy();
 });
});
