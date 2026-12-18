import { afterEach, expect, it, vi } from 'vitest';
import { OpenAiResponsesProvider } from '../src/openai-provider.js';
import { createHybridPlanConfirmations } from '../src/hybrid-plan-confirmations.js';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import type { AiProviderAdapter } from '../src/ai-provider.js';
import { accounts, cleanupTestApps, config, createRepository, createTestApp, transactions } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

it('previews public content and never returns local results or errors to the remote planner', async () => {
  const plan = { version: 1, operations: ['trend', 'spending', 'reduce-spending-10'] };
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  const generateText = vi.fn<AiProviderAdapter['generateText']>(async () => ({
    provider: 'openai', model: 'demo', text: JSON.stringify(plan),
  }));
  const provider: AiProviderAdapter = {
    id: 'openai', label: 'OpenAI', capabilities, generateText,
    status: async () => ({ id: 'openai', label: 'OpenAI', status: 'configured', configured: true,
      models: [{ id: 'demo', status: 'configured', capabilities, capabilitySupport: {
        streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified',
      } }], capabilities }),
  };
  let renamed = false;
  const listTransactions = vi.fn(async () => transactions);
  const app = await createTestApp(createRepository({
    listAccounts: async () => accounts.map(account => ({ ...account, name: renamed ? 'Cuenta nueva' : account.name })),
    listTransactions,
  }), config, undefined, new AiProviderRegistry([provider]));
  const post = (path: string, payload: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/' + path, payload });
  const selection = { provider: 'openai', model: 'demo', goal: 'trend', confirmed: true };
  const publicPreviewResponse = await post('plan', { ...selection, confirmed: false });
  expect(publicPreviewResponse.headers['cache-control']).toBe('no-store');
  const publicPreview = publicPreviewResponse.json();
  expect(publicPreview.preview.model).toBe('demo');
  expect(publicPreview.preview).not.toHaveProperty('confirmationId');
  expect((await post('plan', { ...selection, history: 'private-marker' })).statusCode).toBe(400);
  expect(generateText).not.toHaveBeenCalled();
  expect((await post('plan', selection)).statusCode).toBe(409);
  expect(generateText).not.toHaveBeenCalled();
  expect((await post('plan', { ...selection, confirmationId: publicPreview.confirmationId })).json().plan).toEqual(plan);
  const local = { plan, confirmed: false, startDate: '2026-10-01', endDate: '2026-10-31',
    previousStartDate: '2026-09-01', previousEndDate: '2026-09-30' };
  const preview = (await post('apply-plan', local)).json().localPreview;
  expect(preview).toMatchObject({ accountScope: { accountNames: ['Cuenta corriente'] }, currency: 'EUR' });
  expect(listTransactions).not.toHaveBeenCalled();
  expect((await post('apply-plan', { ...local, confirmed: true })).statusCode).toBe(400);
  const confirmation = { ...local, confirmed: true, revision: preview.revision };
  expect((await post('apply-plan', { ...confirmation, endDate: '2026-10-30' })).statusCode).toBe(409);
  expect((await post('apply-plan', { ...confirmation, plan: { version: 1, operations: ['summary'] } })).statusCode).toBe(409);
  renamed = true;
  expect((await post('apply-plan', confirmation)).statusCode).toBe(409);
  expect(listTransactions).not.toHaveBeenCalled();
  const next = (await post('apply-plan', local)).json().localPreview;
  const result = await post('apply-plan', { ...confirmation, revision: next.revision });
  expect(result.statusCode).toBe(200);
  expect(result.json().data).toMatchObject({ accountScope: { accountNames: ['Cuenta nueva'] } });
  expect(result.json().data.evidence.metrics).toHaveLength(3);
  expect((await post('apply-plan', { ...local, plan: { ...plan, sql: 'private-marker' } })).statusCode).toBe(400);
  expect(generateText).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(generateText.mock.calls)).not.toMatch(/2026|private-marker/);
  generateText.mockResolvedValueOnce({ provider: 'openai', model: 'demo', text: '{"version":1,"operations":["write"]}' });
  const retryPreview = (await post('plan', { ...selection, confirmed: false })).json();
  const retry = { ...selection, confirmationId: retryPreview.confirmationId };
  expect((await post('plan', retry)).statusCode).toBe(422);
  expect((await post('plan', retry)).statusCode).toBe(409);
  expect(generateText).toHaveBeenCalledTimes(2);
});

it('binds a preview to the exact public request and consumes it before awaiting transport', async () => {
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  const fetcher = vi.fn<typeof fetch>(async () => {
    await wait;
    return Response.json({ status: 'completed', output: [
      { type: 'message', content: [{ type: 'output_text', text: '{"version":1,"operations":["trend"]}' }] },
    ] });
  });
  const provider = new OpenAiResponsesProvider({
    apiKey: 'synthetic-only', models: ['demo', 'another'], timeoutMs: 2000, maxContextChars: config.aiMaxContextChars,
  }, fetcher);
  const app = await createTestApp(createRepository(), config, undefined, new AiProviderRegistry([provider]));
  const post = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/plan', payload });
  const selection = { provider: 'openai', model: 'demo', goal: 'trend' };
  const getPreview = async () => (await post({ ...selection, confirmed: false })).json();
  const send = (confirmationId: string, change = {}) => post({ ...selection, ...change, confirmed: true, confirmationId });
  for (const change of [{ goal: 'spending' }, { model: 'another' }]) {
    const { confirmationId } = await getPreview();
    expect((await send(confirmationId, change)).statusCode).toBe(409);
  }
  expect(fetcher).not.toHaveBeenCalled();
  const { preview, confirmationId } = await getPreview();
  const sending = send(confirmationId);
  try {
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect((await send(confirmationId)).statusCode).toBe(409);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('https://api.openai.com/v1/responses');
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual(preview);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally { release(); }
  expect((await sending).json()).toEqual({ plan: { version: 1, operations: ['trend'] } });
});

it('expires confirmations and denies new previews at capacity without evicting valid previews', () => {
  let now = 0;
  const confirmations = createHybridPlanConfirmations(() => now);
  const binding = ['hybrid-plan-preview-v1', { model: 'demo' }];
  const ids = Array.from({ length: 256 }, () => confirmations.issue(binding));
  expect(ids.every(id => typeof id === 'string')).toBe(true);
  expect(new Set(ids).size).toBe(256);
  expect(confirmations.issue(binding)).toBeUndefined();
  now = 299_999;
  expect(confirmations.consume(ids[0], binding)).toBe(true);
  const fresh = confirmations.issue(binding);
  now = 300_000;
  expect(confirmations.consume(ids[1], binding)).toBe(false);
  expect(confirmations.issue(binding)).toBeDefined();
  expect(confirmations.consume(fresh, binding)).toBe(true);
});
