import { afterEach, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import type { AiProviderAdapter } from '../src/ai-provider.js';
import { cleanupTestApps, config, createRepository, createTestApp } from './app-test-fixtures.js';
import { validatedAnalysisAnswer } from '../src/analysis-answer.js';
import { parsePlan } from '../src/analysis-runtime.js';

afterEach(cleanupTestApps);

it('plans locally, reads scoped summaries and explains only validated evidence', async () => {
  const generateText = vi.fn<AiProviderAdapter['generateText']>(async request => ({
    provider: 'ollama', model: request.model,
    text: request.segments.length === 1 ? '{"operations":["spending","trend"]}' : '{"references":["spending"]}',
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
  expect(response.json().data.answer).toMatch(/^Gasto neto registrado:/u);
  expect(generateText).toHaveBeenCalledTimes(2);
  expect(generateText.mock.calls[1]?.[0].segments[1]?.classification).toBe('financial');
});

it('rejects malformed or oversized plans without reflecting provider content', () => {
  for (const text of ['private', ' '.repeat(513), '{"operations":["summary"],"sql":"private"}']) {
    expect(() => parsePlan(text)).toThrow('unavailable');
  }
});

it('returns only backend amounts and abstains on invented, unavailable or malformed references', () => {
  const evidence = {
    currency: 'GBP',
    metrics: [{ operation: 'spending', expenseMinor: 12345 }, { operation: 'trend', unavailable: ['missing-comparison'] }],
  } as Parameters<typeof validatedAnalysisAnswer>[1];
  expect(validatedAnalysisAnswer('{"references":["spending"]}', evidence)).toMatch(/^Gasto neto registrado: 123,45\s*GBP\.$/u);
  for (const invalid of [
    '{"abstain":true}', 'el gasto fue de 9999 libras', '{"references":["spending"],"amountMinor":9999}',
    '{"references":["summary"]}', '{"references":["trend"]}', '{"references":["spending","trend"]}',
    '{"references":["spending","spending"]}', ' '.repeat(513),
  ]) expect(validatedAnalysisAnswer(invalid, evidence)).toBe('No hay evidencia suficiente para responder a esta pregunta.');
});
