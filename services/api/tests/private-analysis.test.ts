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

it('revokes the grant on failure and refuses subsequent inference', async () => {
  const generateText = vi.fn(async () => { throw new Error('test failure'); });
  const provider = { id: 'ollama', generateText } as unknown as AiProviderAdapter;
  for (const stage of ['read', 'provider', 'policy']) {
    const run = privateAnalysis(() => scope, ['summary'], new AbortController().signal);
    const attempt = stage === 'read'
      ? run.read('summary', async () => { throw new Error('read failure'); })
      : run.turn(provider, stage === 'policy' ? 'password=synthetic' : 'gastos', 'plan');
    await expect(attempt).rejects.toThrow();
    await expect(run.turn(provider, 'gastos', 'plan')).rejects.toThrow();
    await expect(run.read('summary', async () => 1)).rejects.toThrow();
  }
  expect(generateText).toHaveBeenCalledTimes(1);
});

it('blocks concurrent operations and discards an outstanding read after revocation', async () => {
  const run = privateAnalysis(() => scope, ['summary'], new AbortController().signal);
  let finish!: (value: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  const first = run.read('summary', () => pending);
  const other = vi.fn(async () => 'unexpected');
  await expect(run.read('summary', other)).rejects.toThrow();
  expect(other).not.toHaveBeenCalled();
  finish('private-marker');
  await expect(first).rejects.toThrow();
});

it.each(['budgetKey', 'modelId', 'scopeRevision'] as const)('discards an in-flight turn when %s changes', async key => {
  const current = { ...scope };
  const run = privateAnalysis(() => current, ['summary'], new AbortController().signal);
  const generateText = vi.fn(async () => {
    current[key] = 'changed';
    return { provider: 'ollama', model: 'demo', text: 'private-marker' };
  });
  const provider = { id: 'ollama', generateText } as unknown as AiProviderAdapter;
  await expect(run.turn(provider, 'gastos', 'plan')).rejects.toThrow();
  current[key] = scope[key];
  await expect(run.turn(provider, 'gastos', 'plan')).rejects.toThrow();
  expect(generateText).toHaveBeenCalledTimes(1);
});
