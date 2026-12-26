import { afterEach, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import type { AiProviderAdapter } from '../src/ai-provider.js';
import { cleanupTestApps, config, createOllamaFixture, createRepository, createTestApp, transactions } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

it.each([
  { current: 'observed', previous: 'empty', reason: 'no-activity' },
  { current: 'empty', previous: 'observed', reason: 'no-activity' },
  { current: 'unconverted', previous: 'observed', reason: 'missing-conversions' },
  { current: 'observed', previous: 'unconverted', reason: 'missing-conversions' },
  { current: 'unclassified', previous: 'observed', reason: 'unclassified-inflow' },
  { current: 'observed', previous: 'unclassified', reason: 'unclassified-inflow' },
  { current: 'unclassified', previous: 'unconverted', reason: 'missing-conversions' },
  { current: 'unclassified', previous: 'empty', reason: 'no-activity' },
  { current: 'observed', previous: 'observed', reason: null },
] as const)('compares only usable periods: current=$current previous=$previous', async ({ current, previous, reason }) => {
  const repository = createRepository({
    listTransactions: vi.fn(async (_account, startDate) => {
      const mode = startDate === '2026-10-01' ? current : previous;
      const transfer = { ...transactions[2]!, date: startDate };
      const row = { ...transactions[0]!, date: startDate, currencyCode: mode === 'unconverted' ? 'USD' : 'EUR' };
      if (mode === 'empty') return [transfer];
      if (mode === 'unclassified') return [row, { ...row, id: 'unclassified', amount: 10_000, category: null }, transfer];
      const consolidated = { ...transactions[0]!, id: 'consolidated', date: startDate };
      return mode === 'unconverted' ? [row, consolidated, transfer] : [row, transfer];
    }),
  });
  const executeTask = vi.fn<NonNullable<AiProviderAdapter['executeTask']>>(async () => ({
    task: 'financial-assistant', text: 'Explicación sintética.',
  }));
  const provider: AiProviderAdapter = {
    id: 'ollama', label: 'Ollama',
    capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
    status: async () => ({ id: 'ollama', label: 'Ollama', status: 'available', model: 'synthetic-model', configured: true, models: [], capabilities: provider.capabilities }),
    generateText: async () => { throw new Error('Expected typed local task'); },
    executeTask,
  };
  const app = await createTestApp(repository, { ...config, aiEnabled: true }, undefined, new AiProviderRegistry([provider]));
  const response = await app.inject({
    method: 'POST', url: '/api/v1/assistant/chat',
    payload: {
      provider: 'ollama', model: 'synthetic-model', question: 'Compara periodos',
      startDate: '2026-10-01', endDate: '2026-10-31', previousStartDate: '2026-09-01', previousEndDate: '2026-09-30',
    },
  });
  expect(response.statusCode).toBe(200);
  expect(executeTask).toHaveBeenCalledTimes(1);
  const request = executeTask.mock.calls[0]?.[0];
  if (request?.task !== 'financial-assistant') throw new Error('Expected typed local context');
  const data = response.json().data;
  expect(data.summary.startDate).toBe('2026-10-01');
  expect(data.answer).toBe('Explicación sintética.');
  if (current === 'unclassified') {
    expect(data.summary).toMatchObject({ unclassifiedInflowMinor: 10_000, incomeMinor: 200_000, expenseMinor: 0, savingsMinor: 200_000, savingsRatePercent: 100 });
    expect(request.context.summary).toMatchObject({ incomeMinor: 200_000, expenseMinor: 0, savingsMinor: 200_000, savingsRatePercent: null, unclassifiedInflowExcluded: true });
  }
  if (reason) expect(request.context).toHaveProperty('comparisonUnavailable', reason);
  if (current === 'unconverted') expect(request.context.summary.savingsRatePercent).toBeNull();
  if (reason) {
    expect(request.context).not.toHaveProperty('comparison');
    expect(data).not.toHaveProperty('comparison');
    expect(data.comparisonUnavailable).toBe(reason);
  } else {
    expect(request.context.comparison).toMatchObject({ expenseMinor: 0, startDate: '2026-09-01' });
    expect(data.comparison).toMatchObject({ expenseMinor: 0, transactionCount: 1 });
    expect(data).not.toHaveProperty('comparisonUnavailable');
  }
});

it('covers assistant comparison, account validation and successful local explanations', async () => {
  const ollama = await createOllamaFixture();
  const listTransactions = vi.fn(async (_account: string, startDate: string) => startDate === '2026-09-01'
    ? [{ ...transactions[0]!, date: '2026-09-01' }] : transactions);
  const repository = createRepository({ listTransactions });
  const app = await createTestApp(repository, {
    ...config,
    aiEnabled: true,
    ollamaBaseURL: ollama.url,
    ollamaModel: 'synthetic-model',
  });
  try {
    const incompleteComparison = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/chat',
      payload: { provider: 'ollama', model: 'synthetic-model', question: 'Compara periodos', startDate: '2026-10-01', endDate: '2026-10-31', previousStartDate: '2026-09-01' },
    });
    expect(incompleteComparison.statusCode).toBe(400);
    expect(incompleteComparison.json().error.code).toBe('INVALID_REQUEST');

    const invalidAccount = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/chat',
      payload: { provider: 'ollama', model: 'synthetic-model', question: 'Resume octubre', startDate: '2026-10-01', endDate: '2026-10-31', accountId: 'missing-account' },
    });
    expect(invalidAccount.statusCode).toBe(400);
    expect(invalidAccount.json().error.code).toBe('INVALID_ACCOUNT');

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/chat',
      payload: {
        provider: 'ollama',
        model: 'synthetic-model',
        question: 'Compara octubre con septiembre',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        previousStartDate: '2026-09-01',
        previousEndDate: '2026-09-30',
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      answer: 'Los gastos parecen estables.',
      answerKind: 'qualitative_explanation',
      comparison: { startDate: '2026-09-01', endDate: '2026-09-30' },
    });
    expect(listTransactions).toHaveBeenCalledTimes(2);
    expect(listTransactions).toHaveBeenCalledWith('account-1', '2026-10-01', '2026-10-31');
    expect(listTransactions).toHaveBeenCalledWith('account-1', '2026-09-01', '2026-09-30');
  } finally {
    await ollama.close();
  }
});
