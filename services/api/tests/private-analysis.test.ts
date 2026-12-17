import { expect, it, vi } from 'vitest';
import { privateAnalysis } from '../src/private-analysis.js';
import type { AiProviderAdapter } from '../src/ai-provider.js';
import { evaluatePrivacyPolicy } from '../src/privacy-policy.js';

const scope = {
  budgetKey: 'demo', accountIds: ['a'], currency: 'EUR', startDate: '2026-01-01',
  endDate: '2026-01-31', scopeRevision: 'one', modelId: 'demo',
};
it('never sends private rounds to remote, including after cancellation or scope changes', async () => {
  const generateText = vi.fn(async () => ({ provider: 'ollama', model: 'demo', text: 'ok' }));
  const provider = { id: 'ollama', generateText } as unknown as AiProviderAdapter;
  for (const change of ['remote', 'budget', 'cancel', 'secret', 'revoke']) {
    const controller = new AbortController();
    const current = { ...scope };
    const run = privateAnalysis(() => current, ['summary'], controller.signal);
    await run.read('summary', async () => 1);
    expect(await run.turn(provider, 'gastos', 'plan')).toBe('ok');
    generateText.mockClear();
    if (change === 'budget') current.budgetKey = 'other';
    if (change === 'cancel') controller.abort();
    if (change === 'revoke') run.revoke();
    await expect(run.turn(change === 'remote' ? { ...provider, id: 'openai' } : provider,
      'private-marker', 'plan', change === 'secret' ? 'password=synthetic' : 'history-marker')).rejects.toThrow();
    expect(generateText).not.toHaveBeenCalled();
  }
});

it('benchmarks synthetic ES/EN sensitive content against public controls', () => {
  const corpus = [
    'IBAN ES91 2100 0418 4502 0005 1332', 'DNI 12345678Z', 'NIE X1234567L',
    'password=synthetic', 'Mi nombre es Ana Ejemplo', 'I work at Sample Company',
    'What is inflation?', 'Explica el IPC',
  ];
  const blocked = corpus.map(content => !evaluatePrivacyPolicy({
    destination: 'remote', purpose: 'public-general-assistant',
    segments: [{ content, classification: 'public', source: 'user-input', trust: 'untrusted' }],
  }).allowed);
  expect(blocked).toEqual([true, true, true, true, false, false, false, false]);
});
