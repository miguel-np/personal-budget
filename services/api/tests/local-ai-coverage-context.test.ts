import { expect, it, vi } from 'vitest';
import { LocalAiClient } from '../src/local-ai.js';
import type { AssistantContext } from '../src/local-ai.js';

const config = { enabled: true, baseURL: 'http://127.0.0.1:11434', model: 'synthetic-model', timeoutMs: 1_000 };
const context: AssistantContext = {
  question: 'Explica el resultado cualitativamente.',
  summary: {
    currency: 'EUR', startDate: '2026-10-01', endDate: '2026-10-31',
    incomeMinor: 200_000, expenseMinor: 10_000, savingsMinor: 190_000,
    savingsRatePercent: 95, transactionCount: 2, excludedTransferCount: 1, unconvertedTransactionCount: 0, warnings: [],
  },
  expensesByCategory: [{ categoryName: 'Alimentación', amountMinor: 10_000, transactionCount: 1 }],
};

it('retains the partial classification flag in the serialized bounded local context', async () => {
  let requestBody = '';
  const partialSummary = { ...context.summary, savingsRatePercent: null, unclassifiedInflowExcluded: true as const,
    warnings: Array.from({ length: 4 }, () => 'Aviso sintético ' + 'x'.repeat(150)) };
  const partialContext = { ...context, summary: partialSummary, comparisonUnavailable: 'unclassified-inflow' as const };
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input).endsWith('/api/tags')) return Response.json({ models: [{ name: 'synthetic-model' }] });
    requestBody = String(init?.body ?? '');
    return Response.json({ message: { content: 'Explicación sintética.' } });
  });
  const client = new LocalAiClient({ ...config, maxContextChars: 500 }, fetcher);
  await client.explain(partialContext);
  const payload = JSON.parse(requestBody) as { messages: readonly { content: string }[] };
  const separator = '\nDatos agregados calculados por el backend: ';
  const message = payload.messages[1]?.content ?? '';
  const serialized = message.slice(message.indexOf(separator) + separator.length);
  expect(serialized.length).toBeLessThanOrEqual(500);
  expect(JSON.parse(serialized)).toMatchObject({
    summary: { unclassifiedInflowExcluded: true, savingsRatePercent: null },
    comparisonUnavailable: 'unclassified-inflow',
  });
  expect(JSON.parse(serialized)).not.toHaveProperty('comparison');
});
