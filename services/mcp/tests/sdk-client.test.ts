import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

interface SdkFixture {
  readonly client: Client;
  readonly server: ReturnType<typeof createServer>;
  readonly close: () => Promise<void>;
}

const ALL_TOOL_NAMES = [
  'get_monthly_summary', 'get_spending_by_category', 'compare_periods', 'get_yearly_overview',
  'get_uncategorized_transactions', 'get_recurring_candidates', 'simulate_budget_change',
  'get_financial_findings', 'get_budget_alerts', 'get_budget_improvement_context',
  'project_cash_flow', 'get_net_worth_summary',
];
const fixtures: SdkFixture[] = [];

async function startSdkFixture(handler: (request: IncomingMessage, response: ServerResponse) => void, allowedTools: readonly string[] = ALL_TOOL_NAMES): Promise<SdkFixture> {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Synthetic API failed to listen.');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('services/mcp/server.mjs')],
    env: {
      ...process.env,
      PERSONAL_BUDGET_API_URL: 'http://127.0.0.1:' + address.port,
      PERSONAL_BUDGET_MCP_API_TIMEOUT_MS: '5000',
      PERSONAL_BUDGET_MCP_ALLOWED_TOOLS: allowedTools.join(','),
    },
  });
  const client = new Client(
    { name: 'sdk-interop-client', version: '1.0.0' },
    { versionNegotiation: { mode: 'legacy' } },
  );
  await client.connect(transport);
  const fixture: SdkFixture = {
    client,
    server,
    close: async () => {
      await client.close().catch(() => undefined);
      server.closeAllConnections();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
  fixtures.push(fixture);
  return fixture;
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close();
});

function syntheticApi(_request: IncomingMessage, response: ServerResponse): void {
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({
    data: {
      currency: 'EUR', startDate: '2026-10-01', endDate: '2026-10-31',
      incomeMinor: 300_000, expenseMinor: 5_734, savingsMinor: 294_266,
      savingsRatePercent: 98.09, transactionCount: 4, excludedTransferCount: 0,
      expensesByCategory: [
        { categoryName: 'Comida', amountMinor: 4_500, transactionCount: 1 },
        { categoryName: 'Sin categoría', amountMinor: 1_234, transactionCount: 1 },
      ],
      warnings: [],
    },
  }));
}

describe('MCP interop through the official MCP SDK client', () => {
  it('handshakes, lists the reviewed tools and returns structured results', async () => {
    const { client } = await startSdkFixture(syntheticApi);
    expect(client.getProtocolEra()).toBe('legacy');

    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining([
      'get_monthly_summary', 'get_spending_by_category', 'compare_periods', 'get_yearly_overview',
      'get_uncategorized_transactions', 'get_recurring_candidates', 'simulate_budget_change',
      'get_financial_findings', 'get_budget_alerts', 'get_budget_improvement_context',
      'project_cash_flow', 'get_net_worth_summary',
    ]));
    expect(tools.tools.every((tool) => /read-only|non-persisting/i.test(tool.description ?? ''))).toBe(true);
    expect(tools.tools.length).toBe(12);

    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((prompt) => prompt.name)).toEqual(expect.arrayContaining([
      'monthly_financial_review', 'budget_coaching', 'cash_flow_review', 'recurring_payment_audit', 'wealth_review',
    ]));
    const workflow = await client.getPrompt({ name: 'wealth_review', arguments: {} });
    expect(workflow.messages[0]?.content).toMatchObject({ type: 'text' });

    const summary = await client.callTool({ name: 'get_monthly_summary', arguments: { month: '2026-10' } });
    expect(summary.isError).toBe(false);
    expect(summary.structuredContent).toMatchObject({ currency: 'EUR', incomeMinor: 300_000, expenseMinor: 5_734 });
    expect(summary.content.some((item) => item.type === 'text' && item.text.includes('300000'))).toBe(true);

    const spending = await client.callTool({ name: 'get_spending_by_category', arguments: { startDate: '2026-10-01', endDate: '2026-10-31' } });
    expect(spending.structuredContent).toMatchObject({
      currency: 'EUR',
      expensesByCategory: expect.arrayContaining([
        expect.objectContaining({ categoryName: 'Comida', amountMinor: 4_500 }),
      ]),
    });
  });

  it('fails closed for unknown tools and invalid arguments', async () => {
    let apiRequests = 0;
    const { client } = await startSdkFixture((request, response) => {
      apiRequests += 1;
      syntheticApi(request, response);
    });

    await client.listTools();

    const unknown = await client.callTool({ name: 'run_shell', arguments: { command: 'whoami' } });
    expect(unknown.isError).toBe(true);
    expect(unknown.content).toContainEqual({
      type: 'text',
      text: 'Unknown tool; no action was taken.',
    });

    const invalid = await client.callTool({ name: 'get_monthly_summary', arguments: { month: '2026-99', extra: 'bad' } });
    expect(invalid.isError).toBe(true);
    expect(invalid.content).toContainEqual({
      type: 'text',
      text: 'Tool arguments contain unsupported fields.',
    });
    expect(apiRequests).toBe(0);
  });

  it('reports hypothetical simulations without persisting anything', async () => {
    const { client } = await startSdkFixture(syntheticApi);
    const simulation = await client.callTool({
      name: 'simulate_budget_change',
      arguments: { startDate: '2026-10-01', endDate: '2026-10-31', categoryName: 'Comida', reductionPercent: 10 },
    });
    expect(simulation.isError).toBe(false);
    expect(simulation.structuredContent).toMatchObject({ persisted: false, isEstimate: true, estimatedReductionMinor: 450 });
  });

  it('keeps financial tools hidden and non-invokable through the official SDK by default', async () => {
    let apiRequests = 0;
    const { client } = await startSdkFixture((request, response) => {
      apiRequests += 1;
      syntheticApi(request, response);
    }, []);

    expect((await client.listTools()).tools).toHaveLength(0);
    expect((await client.listPrompts()).prompts).toHaveLength(0);
    const denied = await client.callTool({ name: 'get_monthly_summary', arguments: { month: '2026-10' } });
    expect(denied.isError).toBe(true);
    expect(denied.content).toContainEqual({
      type: 'text',
      text: 'Tool is not authorized by local configuration; no data was shared.',
    });
    expect(apiRequests).toBe(0);
  });


});
