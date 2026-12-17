import { afterEach, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import type { AiProviderAdapter } from '../src/ai-provider.js';
import { cleanupTestApps, config, createRepository, createTestApp } from './app-test-fixtures.js';
import { parsePlan } from '../src/analysis-runtime.js';

afterEach(cleanupTestApps);

it('plans locally, reads scoped summaries and explains only validated evidence', async () => {
  const generateText = vi.fn<AiProviderAdapter['generateText']>(async request => ({
    provider: 'ollama', model: request.model,
    text: request.segments.length === 1 ? '{"operations":["spending","trend"]}' : 'Explicación',
  }));
  const provider: AiProviderAdapter = {
    id: 'ollama', label: 'Ollama',
    capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
    status: async () => ({ id: 'ollama', label: 'Ollama', status: 'available', model: 'demo',
      configured: true, models: [], capabilities: provider.capabilities }),
    generateText,
  };
  const app = await createTestApp(createRepository(), { ...config, aiEnabled: true },
    undefined, new AiProviderRegistry([provider]));
  const response = await app.inject({
    method: 'POST', url: '/api/v1/assistant/chat',
    payload: {
      provider: 'ollama', model: 'demo', question: 'Compara periodos', analysis: true,
      startDate: '2026-10-01', endDate: '2026-10-31', previousStartDate: '2026-09-01', previousEndDate: '2026-09-30',
    },
  });
  expect(response.statusCode).toBe(200);
  expect(response.json().data.evidence.metrics).toHaveLength(2);
  expect(generateText).toHaveBeenCalledTimes(2);
  expect(generateText.mock.calls[1]?.[0].segments[1]?.classification).toBe('financial');
});

it('rejects malformed or oversized plans without reflecting provider content', () => {
  for (const text of ['private', ' '.repeat(513), '{"operations":["summary"],"sql":"private"}']) {
    expect(() => parsePlan(text)).toThrow('unavailable');
  }
});
