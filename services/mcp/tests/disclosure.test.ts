import { expect, it, vi } from 'vitest';
import { createExecutor } from '../tool-executors.mjs';
import { createMcpHandler } from '../server.mjs';

const period = { startDate: '2026-01-01', endDate: '2026-01-31' };

it.each([0, 49, 50, 51])('reports alert truncation at %i items', async (length) => {
  const read = createExecutor(async () => ({ data: { alerts: Array(length).fill({}), categories: [] } }));
  expect(await read('get_budget_alerts', {})).toMatchObject({
    truncated: length > 50,
    pagination: { alerts: { total: length, delivered: Math.min(length, 50) } },
  });
});

it.each([0, 24, 25, 26])('reports goal truncation at %i items independently of proposals', async (length) => {
  const read = createExecutor(async () => ({ data: { baseline: {}, proposals: [], savingsGoals: Array(length).fill({}) } }));
  expect(await read('get_budget_improvement_context', {})).toMatchObject({
    truncated: length > 25,
    pagination: { savingsGoals: { total: length, delivered: Math.min(length, 25) } },
  });
});

it.each([0, 199, 200, 201])('uses upstream pagination for %i transactions', async (total) => {
  const read = createExecutor(async () => ({ data: Array(Math.min(total, 200)).fill({}), pagination: { total } }));
  expect(await read('get_uncategorized_transactions', period)).toMatchObject({
    truncated: total > 200,
    total,
    delivered: Math.min(total, 200),
  });
});

it('uses one annual snapshot and rejects inconsistent monthly results', async () => {
  const months = Array.from({ length: 12 }, (_, index) => ({
    startDate: new Date(Date.UTC(2026, index, 1)).toISOString().slice(0, 10),
    endDate: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10),
    currency: 'EUR',
    incomeMinor: 10,
    expenseMinor: 4,
    savingsMinor: 6,
    unconvertedTransactionCount: 1,
  }));
  const fetchReport = vi.fn(async () => ({ data: { year: 2026, currency: 'EUR', months } }));
  const read = createExecutor(fetchReport);
  const result = await read('get_yearly_overview', { year: 2026 });
  expect(result).toMatchObject({
    months: expect.arrayContaining([expect.objectContaining({ month: '2026-03', allAmountsConverted: false })]),
  });
  expect(fetchReport).toHaveBeenCalledTimes(1);
  months[2]!.currency = 'USD';
  await expect(read('get_yearly_overview', { year: 2026 })).rejects.toThrow();
  months[2]!.currency = 'EUR';
  months[2]!.endDate = '2026-03-30';
  await expect(read('get_yearly_overview', { year: 2026 })).rejects.toThrow();
  months.pop();
  await expect(read('get_yearly_overview', { year: 2026 })).rejects.toThrow();
});

it('restricts both serialized and structured tool output to selected nested fields', async () => {
  const name = 'get_recurring_candidates';
  const allowedTools = [name];
  const handle = createMcpHandler({ allowedTools, fields: { [name]: ['candidates.occurrenceCount'] } });
  const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: period } };
  vi.stubGlobal('fetch', async () =>
    Response.json({ data: [{ payee: 'private', accountId: 'private', occurrenceCount: 7 }] }),
  );
  try {
    const reply = await handle(message);
    expect(reply).toMatchObject({ result: { structuredContent: { candidates: [{ occurrenceCount: 7 }] } } });
    expect(JSON.stringify(reply)).not.toContain('private');
    expect(() => createMcpHandler({ allowedTools, fields: { [name]: ['*'] } })).toThrow();
    expect(() => createMcpHandler({ allowedTools, fields: { unknown: ['amount'] } })).toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});
