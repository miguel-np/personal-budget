import { afterEach, expect, it, vi } from 'vitest';
import { cleanupTestApps, config, createRepository, createTestApp } from './app-test-fixtures.js';

afterEach(async () => { vi.unstubAllGlobals(); await cleanupTestApps(); });

const model = 'synthetic-model';
const payload = {
  analysis: true, model, provider: 'ollama', question: 'private-marker', startDate: '2026-10-01', endDate: '2026-10-31',
  previousStartDate: '2026-09-01', previousEndDate: '2026-09-30',
};

it.each([2, 4])('runs the complete local adapter with a %i turn cap and no remote requests', async max => {
  const calls: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: model }] });
    const body = JSON.parse(String(init?.body));
    calls.push(body.messages[1].content);
    const operations = ['spending', 'summary', 'categories'];
    const reply = calls.length <= 3 ? { operations: [operations[calls.length - 1]] }
      : { references: [calls[1]!.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/u)?.[0]] };
    return Response.json({ message: { content: JSON.stringify(reply) } });
  });
  vi.stubGlobal('fetch', fetcher);
  const repo = createRepository();
  const app = await createTestApp(repo, { ...config, aiEnabled: true, ollamaModel: model, aiAnalysisMaxTurns: max,
    openAiApiKey: 'synthetic-only', openAiModel: 'external' });
  const result = await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload });
  expect(result.statusCode).toBe(200);
  const data = result.json().data;
  expect(data.rounds).toBe(max);
  expect(calls).toHaveLength(max);
  expect(repo.listTransactions).toHaveBeenCalledOnce();
  for (const [url] of fetcher.mock.calls) expect(new URL(String(url)).origin).toBe(config.ollamaBaseURL);
  for (const text of calls) {
    expect(text).toContain('private-marker');
    expect(text).not.toMatch(/expense-1|account-1|Cuenta corriente/u);
  }
  expect(data.evidence.metrics[0]).toMatchObject({ operation: 'spending', expenseMinor: 10_000 });
  if (max === 2) expect(data).toMatchObject({ partial: true, answerEvidenceIds: [] });
  else expect(data.answerEvidenceIds).toEqual([data.evidence.metrics[0].evidenceId]);
});

it('rejects overlapping analysis periods before accessing Ollama or the repository', async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const repo = createRepository();
  const app = await createTestApp(repo, { ...config, aiEnabled: true, ollamaModel: model });
  const result = await app.inject({ method: 'POST', url: '/api/v1/assistant/chat',
    payload: { ...payload, previousStartDate: '2026-10-15', previousEndDate: '2026-11-15' } });
  expect(result.statusCode).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
  expect(repo.listAccounts).not.toHaveBeenCalled();
  expect(repo.listTransactions).not.toHaveBeenCalled();
});
