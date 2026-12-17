import { afterEach, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import type { AiProviderAdapter } from '../src/ai-provider.js';
import { cleanupTestApps, config, createRepository, createTestApp } from './app-test-fixtures.js';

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
  const app = await createTestApp(createRepository(), config, undefined, new AiProviderRegistry([provider]));
  const post = (path: string, payload: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/' + path, payload });
  const selection = { provider: 'openai', model: 'demo', goal: 'trend', confirmed: true };
  expect((await post('plan', { ...selection, confirmed: false })).json().preview.model).toBe('demo');
  expect((await post('plan', { ...selection, history: 'private-marker' })).statusCode).toBe(400);
  expect(generateText).not.toHaveBeenCalled();
  expect((await post('plan', selection)).json().plan).toEqual(plan);
  const local = { plan, confirmed: true, startDate: '2026-10-01', endDate: '2026-10-31',
    previousStartDate: '2026-09-01', previousEndDate: '2026-09-30' };
  expect((await post('apply-plan', local)).json().data.evidence.metrics).toHaveLength(3);
  expect((await post('apply-plan', { ...local, plan: { ...plan, sql: 'private-marker' } })).statusCode).toBe(400);
  expect(generateText).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(generateText.mock.calls)).not.toMatch(/2026|private-marker/);
  generateText.mockResolvedValueOnce({ provider: 'openai', model: 'demo', text: '{"version":1,"operations":["write"]}' });
  expect((await post('plan', selection)).statusCode).toBe(422);
});
