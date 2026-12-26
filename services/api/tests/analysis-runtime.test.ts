import { afterEach, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import type { AiProviderAdapter } from '../src/ai-provider.js';
import { accounts, cleanupTestApps, config, createRepository, createTestApp } from './app-test-fixtures.js';
import { identifyAnalysisEvidence, validatedAnalysisAnswer } from '../src/analysis-answer.js';
import { parsePlan } from '../src/analysis-runtime.js';

afterEach(() => { vi.useRealTimers(); });
afterEach(cleanupTestApps);

it('plans locally, reads scoped summaries and explains only validated evidence', async () => {
  const generateText = vi.fn<AiProviderAdapter['generateText']>(async request => {
    const evidence = request.segments[1]?.content;
    const ids = evidence ? [JSON.parse(evidence).metrics[0].evidenceId] : [];
    return { provider: 'ollama', model: request.model,
      text: evidence ? JSON.stringify({ references: ids }) : '{"operations":["spending","trend","categories"]}' };
  });
  const provider: AiProviderAdapter = {
    id: 'ollama', label: 'Ollama',
    capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
    status: async () => ({ id: 'ollama', label: 'Ollama', status: 'available', model: 'demo',
      configured: true, models: [], capabilities: provider.capabilities }),
    generateText,
  };
  const app = await createTestApp(createRepository(), { ...config, aiEnabled: true },
    undefined, new AiProviderRegistry([provider]));
  const request = () => app.inject({
    method: 'POST', url: '/api/v1/assistant/chat',
    payload: {
      provider: 'ollama', model: 'demo', question: 'Compara periodos', analysis: true,
      startDate: '2026-10-01', endDate: '2026-10-31', previousStartDate: '2026-09-01', previousEndDate: '2026-09-30',
    },
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T04:05:06.789Z'));
  const first = await request();
  vi.setSystemTime(new Date('2026-12-01T04:07:08.910Z'));
  const second = await request();
  expect(first.statusCode).toBe(200);
  expect(second.statusCode).toBe(200);
  const a = first.json().data;
  const b = second.json().data;
  expect(a.evidence.metrics).toHaveLength(3);
  expect(a.evidence.calculatedAt).toBe('2026-12-01T04:05:06.789Z');
  expect(b.evidence.calculatedAt).toBe('2026-12-01T04:07:08.910Z');
  const localCategory = a.evidence.metrics.find((metric: { operation: string }) => metric.operation === 'categories');
  expect(localCategory.categories).toEqual([{ label: 'Alimentación', amountMinor: 10_000, movementCategoryId: 'food' }]);
  const modelEvidence = generateText.mock.calls[1]?.[0].segments[1]?.content ?? '';
  expect(JSON.parse(modelEvidence).metrics[2].categories).toEqual([{ label: 'Alimentación', amountMinor: 10_000 }]);
  expect(modelEvidence).not.toContain('movementCategoryId');
  expect(modelEvidence).not.toContain('calculatedAt');
  expect(a.answer).toMatch(/^Gasto neto registrado:/u);
  expect(a.answerEvidenceIds).toEqual([a.evidence.metrics[0].evidenceId]);
  expect(b.answerEvidenceIds).toEqual([b.evidence.metrics[0].evidenceId]);
  expect(a.answerEvidenceIds[0]).not.toBe(b.answerEvidenceIds[0]);
  expect(generateText).toHaveBeenCalledTimes(4);
  expect(generateText.mock.calls[1]?.[0].segments[1]?.classification).toBe('financial');
});

it('reports the effective scope of the calculation separately from the global preference', async () => {
  const generateText = vi.fn<AiProviderAdapter['generateText']>(async request => ({ provider: 'ollama', model: request.model,
    text: request.segments[1] ? '{"abstain":true}' : '{"operations":["spending"]}' }));
  const provider: AiProviderAdapter = {
    id: 'ollama', label: 'Ollama',
    capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
    status: async () => ({ id: 'ollama', label: 'Ollama', status: 'available', model: 'demo', configured: true, models: [], capabilities: provider.capabilities }),
    generateText,
  };
  const repository = createRepository({ listAccounts: async () => [...accounts, { ...accounts[0]!, id: 'account-2', name: 'Otra cuenta' }],
    listTransactions: async () => [] });
  const app = await createTestApp(repository, { ...config, aiEnabled: true }, undefined, new AiProviderRegistry([provider]));
  const consult = (accountId?: string, followUp?: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload: {
    provider: 'ollama', model: 'demo', analysis: true, question: 'Gastos', startDate: '2026-10-01', endDate: '2026-10-31',
    ...(accountId ? { accountId } : {}), followUp,
  } });
  const all = await consult();
  const filtered = await consult('account-1');
  expect(all.statusCode).toBe(200);
  expect(filtered.statusCode).toBe(200);
  expect(all.json().data.accountScope).toMatchObject({ mode: 'all', effectiveMode: 'all', accountIds: ['account-1', 'account-2'] });
  expect(filtered.json().data.accountScope).toMatchObject({ mode: 'all', effectiveMode: 'selected', accountIds: ['account-1'] });
  const previous = { ...all.json().data.continuation, question: 'Gastos' };
  const count = generateText.mock.calls.length;
  expect((await consult('account-1', previous)).statusCode).toBe(409);
  expect((await consult(undefined, previous)).statusCode).toBe(409);
  expect(generateText).toHaveBeenCalledTimes(count);
  const same = { ...filtered.json().data.continuation, question: 'Gastos' };
  expect((await consult('account-1', same)).statusCode).toBe(200);
  expect(generateText.mock.calls[count]?.[0].segments[0]?.content).toContain('previousOperations');
  expect((await consult('account-1', same)).statusCode).toBe(409);
  const choice = await app.inject({ method: 'PUT', url: '/api/v1/preferences/accounts', payload: { mode: 'selected', accountIds: ['account-2'] } });
  expect(choice.statusCode).toBe(200);
  const selected = await consult();
  expect(selected.statusCode).toBe(200);
  expect(selected.json().data.accountScope).toMatchObject({ mode: 'selected', effectiveMode: 'selected', accountIds: ['account-2'] });
  expect(generateText.mock.calls.flatMap(([request]) => request.segments.map(segment => segment.content)).join(' ')).not.toContain('account-2');
});

it('rejects malformed or oversized plans without reflecting provider content', () => {
  for (const text of ['private', ' '.repeat(513), '{"operations":["summary"],"sql":"private"}']) {
    expect(() => parsePlan(text)).toThrow('unavailable');
  }
});

it('returns only backend amounts and abstains on invented, unavailable or malformed references', () => {
  const source = {
    currency: 'GBP',
    metrics: [{ operation: 'spending', expenseMinor: 12345 }, { operation: 'trend', unavailable: ['missing-comparison'] }],
  } as Parameters<typeof identifyAnalysisEvidence>[0];
  const evidence = identifyAnalysisEvidence(source);
  const id = evidence.metrics[0]!.evidenceId;
  const unavailable = evidence.metrics[1]!.evidenceId;
  const foreign = identifyAnalysisEvidence(source).metrics[0]!.evidenceId;
  const result = validatedAnalysisAnswer(JSON.stringify({ references: [id] }), evidence);
  expect(result.answer).toMatch(/^Gasto neto registrado: 123,45\s*GBP\.$/u);
  expect(result.answerEvidenceIds).toEqual([id]);
  for (const invalid of [
    '{"abstain":true}', 'el gasto fue de 9999 libras', JSON.stringify({ references: [id], amountMinor: 9999 }),
    '{"references":["spending"]}', JSON.stringify({ references: [unavailable] }), JSON.stringify({ references: [id, foreign] }),
    JSON.stringify({ references: [id, id] }), ' '.repeat(513),
  ]) expect(validatedAnalysisAnswer(invalid, evidence)).toEqual({
    answer: 'No hay evidencia suficiente para responder a esta pregunta.', answerEvidenceIds: [],
  });
});
