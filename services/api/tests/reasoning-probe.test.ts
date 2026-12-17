import { afterEach, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import type { AiProviderAdapter } from '../src/ai-provider.js';
import { cleanupTestApps, config, createRepository, createTestApp } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

it('only starts a synthetic probe for a confirmed request within the remote limit', async () => {
  const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
  const probeEffort = vi.fn<NonNullable<AiProviderAdapter['probeEffort']>>(async () => undefined);
  const provider: AiProviderAdapter = {
    id: 'openai', label: 'OpenAI', capabilities, probeEffort,
    generateText: vi.fn(),
    status: async () => ({ id: 'openai', label: 'OpenAI', status: 'configured', configured: true, capabilities,
      models: [{ id: 'demo', status: 'configured', capabilities, capabilitySupport: {
        streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified',
      }, reasoning: [{ effort: 'low', expiresAt: 1_800_003_600_000, verifiedAt: 1_800_000_000_000 }] }],
    }),
  };
  const repository = createRepository();
  const app = await createTestApp(repository, { ...config, openAiMaxRequestsPerMinute: 1 },
    undefined, new AiProviderRegistry([provider]));
  const post = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/check-effort', payload });
  const body = { provider: 'openai', model: 'demo', effort: 'low', confirmed: true };
  expect((await post({ ...body, confirmed: false })).statusCode).toBe(400);
  expect((await post({ ...body, question: 'Texto de prueba que no debe salir' })).statusCode).toBe(400);
  expect(probeEffort).not.toHaveBeenCalled();
  expect((await post(body)).json().levels).toMatchObject([{ effort: 'low' }]);
  expect((await post(body)).statusCode).toBe(429);
  expect(probeEffort).toHaveBeenCalledExactlyOnceWith('demo', 'low', expect.any(AbortSignal));
  expect(provider.generateText).not.toHaveBeenCalled();
  expect(repository.listTransactions).not.toHaveBeenCalled();
});
