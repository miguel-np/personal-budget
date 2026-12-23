import { afterEach, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import type { AiProviderAdapter, ProviderGenerationRequest } from '../src/ai-provider.js';
import { config, createRepository, createTestApp, cleanupTestApps } from './app-test-fixtures.js';

import { prepareRemoteInput } from '../src/remote-ai.js';

afterEach(cleanupTestApps);

it('binds personal disclosures to an exact preview and never retries a consumed consent', async () => {
  let capturedRequest: ProviderGenerationRequest | undefined;
  const openAi: AiProviderAdapter = {
    id: 'openai',
    label: 'OpenAI API',
    capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
    status: vi.fn(async () => ({
      id: 'openai' as const,
      label: 'OpenAI API',
      status: 'available' as const,
      configured: true,
      model: 'synthetic-openai-model',
      models: [
        {
          id: 'synthetic-openai-model',
          status: 'available' as const,
          capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
          capabilitySupport: {
            streaming: 'unverified' as const,
            structuredOutput: 'unverified' as const,
            toolCalling: 'unverified' as const,
          },
        },
      ],
      capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
    })),
    generateText: vi.fn(async (request: ProviderGenerationRequest) => {
      capturedRequest = request;
      return { provider: 'openai' as const, model: 'synthetic-openai-model', text: 'Explicación pública sintética.' };
    }),
  };
  const registry = new AiProviderRegistry([openAi]);
  const repository = createRepository();
  const app = await createTestApp(repository, config, undefined, registry);

  const payload = {
    provider: 'openai',
    model: 'synthetic-openai-model',
    mode: 'custom',
    question: 'Analiza mis ingresos',
    accountIds: ['account-1'],
    startDate: '2026-10-01',
    endDate: '2026-10-31',
    fields: ['amount'],
    offset: 0,
    limit: 1,
  };
  const post = (body: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/sharing', payload: body });
  const preview = await post(payload);
  expect(preview.statusCode).toBe(200);
  expect(preview.json().input).toContain('200000');
  expect(preview.json().input).not.toContain('account-1');
  expect(preview.json().input).not.toContain('income-1');
  expect(openAi.generateText).not.toHaveBeenCalled();
  const approved = { ...payload, confirmed: true, confirmationId: preview.json().confirmationId };
  expect((await post({ ...approved, fields: ['id'] })).statusCode).toBe(409);
  expect((await post(approved)).statusCode).toBe(409);
  for (const change of [{ model: 'other' }, { question: 'Otro texto' }, { startDate: '2026-09-01' }]) {
    const review = await post(payload);
    expect((await post({ ...approved, confirmationId: review.json().confirmationId, ...change })).statusCode).toBe(409);
  }
  expect((await post({ ...payload, question: 'password=secret-example' })).statusCode).toBe(422);
  expect((await post({ ...payload, accountIds: ['outside'] })).statusCode).toBe(400);
  expect((await post({ ...payload, mode: 'manual' })).json().total).toBe(0);
  expect((await post({ ...payload, mode: 'totals' })).json().input).toContain('incomeMinor');
  expect((await post({ ...payload, mode: 'reduced', fields: ['id'] })).json().input).not.toContain('income-1');
  expect(openAi.generateText).not.toHaveBeenCalled();
  const fresh = await post(payload);
  const valid = { ...approved, confirmationId: fresh.json().confirmationId };
  const results = await Promise.all([post(valid), post(valid)]);
  expect(results.map((item) => item.statusCode).sort()).toEqual([200, 409]);
  expect(openAi.generateText).toHaveBeenCalledTimes(1);
  expect(prepareRemoteInput(capturedRequest!, 4000)).toEqual(fresh.json().input);
});

it('matches the OpenAI transport body to the review, rejects changed records and discarded tokens', async () => {
  const { OpenAiResponsesProvider } = await import('../src/openai-provider.js');
  const wire = vi.fn<typeof fetch>(async () =>
    Response.json({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'Listo' }] }],
    }),
  );
  const provider = new OpenAiResponsesProvider(
    { apiKey: 'demo-key', model: 'demo-model', maxContextChars: 4000, timeoutMs: 10000 },
    wire,
  );
  const row = { id: 'hidden-id', account: 'account-1', amount: -3200, date: '2026-10-12', notes: 'nota privada' };
  const app = await createTestApp(
    createRepository({ listTransactions: async () => [row] }),
    { ...config, openAiApiKey: 'demo-key' },
    undefined,
    new AiProviderRegistry([provider]),
  );
  const payload = {
    provider: 'openai',
    model: 'demo-model',
    mode: 'custom',
    question: 'Analiza mis gastos',
    accountIds: ['account-1'],
    startDate: '2026-10-01',
    endDate: '2026-10-31',
    fields: ['amount'],
    offset: 0,
    limit: 1,
  };
  const post = (body: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/sharing', payload: body });
  const approve = (confirmationId: string) => post({ ...payload, confirmationId, confirmed: true });
  const first = (await post(payload)).json();
  await app.inject({
    method: 'POST',
    url: '/api/v1/assistant/sharing/discard',
    payload: { confirmationId: first.confirmationId },
  });
  expect((await approve(first.confirmationId)).statusCode).toBe(409);
  const second = (await post(payload)).json();
  row.id = 'updated-id';
  expect((await approve(second.confirmationId)).statusCode).toBe(409);
  const third = (await post(payload)).json();
  row.amount -= 1;
  expect((await approve(third.confirmationId)).statusCode).toBe(409);
  expect((await post({ ...payload, question: 'demo-key' })).statusCode).toBe(422);
  const review = (await post(payload)).json();
  expect(wire).not.toHaveBeenCalled();
  expect((await approve(review.confirmationId)).json()).toEqual({ answer: 'Listo' });
  expect(wire).toHaveBeenCalledOnce();
  const [url, options] = wire.mock.calls[0]!;
  expect(url).toBe(review.destination);
  expect(JSON.parse(String(options?.body))).toEqual({
    input: review.input,
    model: payload.model,
    instructions: review.instructions,
    max_output_tokens: 512,
    stream: false,
    store: false,
  });
  expect(review.input).not.toContain('nota privada');
  expect(review.input).not.toContain('updated-id');
});

it('limits sharing requests before validation and reports when to retry', async () => {
  const app = await createTestApp(createRepository(), config);
  const post = () => app.inject({ method: 'POST', url: '/api/v1/assistant/sharing', payload: {} });
  for (let attempt = 0; attempt < 30; attempt++) {
    expect((await post()).statusCode).toBe(400);
  }
  const blocked = await post();
  expect(blocked.statusCode).toBe(429);
  expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
});
