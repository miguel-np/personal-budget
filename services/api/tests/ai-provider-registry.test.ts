import { describe, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import { AiProviderCancelledError, AiProviderCapabilityUnavailableError, AiProviderUnavailableError } from '../src/ai-provider.js';
import type { AiProviderAdapter, AiProviderStatus } from '../src/ai-provider.js';

const capabilities = {
  textGeneration: true,
  streaming: false,
  structuredOutput: false,
  toolCalling: false,
} as const;
const capabilitySupport = {
  streaming: 'unverified' as const,
  structuredOutput: 'unverified' as const,
  toolCalling: 'unverified' as const,
};

function adapter(id: 'ollama' | 'openai', overrides: Partial<AiProviderAdapter> = {}): AiProviderAdapter {
  const status: AiProviderStatus = {
    id,
    label: id === 'ollama' ? 'Ollama local' : 'OpenAI API',
    status: 'configured',
    configured: true,
    models: [{ id: id === 'ollama' ? 'local-model' : 'remote-model', status: 'configured', capabilities, capabilitySupport }],
    capabilities,
  };
  return {
    id,
    label: status.label,
    capabilities,
    status: vi.fn(async () => status),
    generateText: vi.fn(async () => ({
      provider: id,
      model: status.models[0]!.id,
      text: 'Respuesta sintética.',
    })),
    ...overrides,
  };
}

describe('AI provider registry', () => {
  it('requires explicit provider selection and exposes no default', async () => {
    const openai = adapter('openai');
    const registry = new AiProviderRegistry([openai]);
    await expect(registry.status()).resolves.toMatchObject({
      defaultProvider: null,
      selectionRequired: true,
      providers: [{ id: 'openai', models: [{ id: 'remote-model', status: 'configured', capabilities, capabilitySupport }], status: 'configured' }],
    });
    expect(() => registry.get('ollama')).toThrow(AiProviderUnavailableError);
  });

  it('enforces task-specific provider allowlists without cloud fallback for financial tasks', () => {
    const local = adapter('ollama');
    const remote = adapter('openai');
    const registry = new AiProviderRegistry([local, remote]);

    expect(registry.getForTask('public-assistant', 'openai')).toBe(remote);
    expect(registry.getForTask('financial-assistant', 'ollama')).toBe(local);
    expect(() => registry.getForTask('financial-assistant', 'openai')).toThrow(AiProviderUnavailableError);
    expect(() => registry.getForTask('savings-planning', 'openai')).toThrow(AiProviderUnavailableError);
    expect(() => registry.getForTask('category-classification', 'openai')).toThrow(AiProviderUnavailableError);
    expect(() => registry.getForTask('web-research', 'openai')).toThrow(AiProviderUnavailableError);
  });

  it('does not infer streaming, structured output or tool calling from provider identity', async () => {
    const local = adapter('ollama');
    const registry = new AiProviderRegistry([local]);
    await expect(registry.requireCapability('web-research', 'ollama', 'local-model', 'toolCalling'))
      .rejects.toBeInstanceOf(AiProviderCapabilityUnavailableError);
    await expect(registry.requireCapability('public-assistant', 'ollama', 'local-model', 'streaming'))
      .rejects.toBeInstanceOf(AiProviderCapabilityUnavailableError);
    await expect(registry.requireCapability('financial-assistant', 'ollama', 'unknown-model', 'structuredOutput'))
      .rejects.toBeInstanceOf(AiProviderCapabilityUnavailableError);
  });

  it('routes local task operations only through the task-allowed adapter', async () => {
    const executeTask = vi.fn(async () => ({
      task: 'financial-assistant' as const,
      text: 'synthetic local response',
    }));
    const local = adapter('ollama', { executeTask });
    const remote = adapter('openai');
    const registry = new AiProviderRegistry([local, remote]);
    const context = {
      question: 'Synthetic question',
      summary: {
        currency: 'EUR', startDate: '2026-01-01', endDate: '2026-01-31',
        incomeMinor: 0, expenseMinor: 0, savingsMinor: 0, savingsRatePercent: null,
        transactionCount: 0, excludedTransferCount: 0, unconvertedTransactionCount: 0, warnings: [],
      },
      expensesByCategory: [],
    };
    const result = await registry.runTask('ollama', { task: 'financial-assistant', context });
    expect(result).toMatchObject({ task: 'financial-assistant', text: 'synthetic local response' });
    expect(executeTask).toHaveBeenCalledTimes(1);
    await expect(registry.runTask('openai', { task: 'financial-assistant', context }))
      .rejects.toBeInstanceOf(AiProviderUnavailableError);
  });

  it('rejects duplicate provider identifiers', () => {
    expect(() => new AiProviderRegistry([adapter('openai'), adapter('openai')]))
      .toThrow('Duplicate AI provider adapter.');
  });

  it('preserves caller cancellation rather than converting it to unavailable', async () => {
    const controller = new AbortController();
    const pendingAdapter = adapter('openai', {
      status: vi.fn(async (signal?: AbortSignal) => new Promise<AiProviderStatus>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new AiProviderCancelledError()), { once: true });
      })),
    });
    const registry = new AiProviderRegistry([pendingAdapter]);
    const pending = registry.status(controller.signal);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(AiProviderCancelledError);
  });

  it('reports provider status failures without leaking exception messages', async () => {
    const broken = adapter('openai', {
      status: vi.fn(async () => { throw new Error('synthetic-secret-provider-detail'); }),
    });
    const registry = new AiProviderRegistry([broken]);
    const status = await registry.status();
    expect(status.providers[0]).toMatchObject({
      id: 'openai',
      status: 'unavailable',
      configured: false,
      models: [],
    });
    expect(JSON.stringify(status)).not.toContain('synthetic-secret-provider-detail');
  });
});

it('lists additional local models independently and rejects unknown selections', async () => {
  const { OllamaProviderAdapter } = await import('../src/ai-provider-registry.js');
  const client = (model: string): unknown => ({
    providerGenerationSettings: { model },
    status: async () => ({ model, enabled: true, status: model === 'one' ? 'model_missing' : 'available' }),
    forModel: client,
  });
  const provider = new OllamaProviderAdapter(client('one') as ConstructorParameters<typeof OllamaProviderAdapter>[0],
    {}, ['one', 'two', 'two']);
  expect(await provider.status()).toMatchObject({
    status: 'available', models: [
      { id: 'one', status: 'model_missing', evidence: { schemaVersion: 1, observation: 'none',
        advanced: { streaming: 'unknown', structuredOutput: 'unknown', toolCalling: 'unknown' } } },
      { id: 'two', status: 'available', evidence: { schemaVersion: 1, observation: 'local-model-detected',
        advanced: { streaming: 'unknown', structuredOutput: 'unknown', toolCalling: 'unknown' } } },
    ],
  });
  expect(() => provider.generateText({
    model: 'unknown', purpose: 'public-general-assistant', instructions: 'test', segments: [], maxOutputTokens: 10,
  })).toThrow(AiProviderUnavailableError);
});

it.each([200, 503])('dispatches the selected Ollama alternative exactly once without fallback (HTTP %i)', async (statusCode) => {
  const { LocalAiClient } = await import('../src/local-ai.js');
  const { OllamaProviderAdapter } = await import('../src/ai-provider-registry.js');
  const sent: { model: string; url: string }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === 'http://127.0.0.1:11434/api/tags') return Response.json({ models: [{ name: 'one' }, { name: 'two' }] });
    if (url !== 'http://127.0.0.1:11434/api/chat' || init?.method !== 'POST' || typeof init.body !== 'string') {
      throw new Error('Unexpected mocked request.');
    }
    const { model } = JSON.parse(init.body) as { model: string };
    sent.push({ model, url });
    return Response.json({ message: { content: 'Respuesta sintética.' } }, { status: statusCode });
  });
  const primary = new LocalAiClient({ enabled: true, baseURL: 'http://127.0.0.1:11434', model: 'one',
    timeoutMs: 1_000, maxContextChars: 2_000 }, fetcher);
  const remote = adapter('openai');
  const registry = new AiProviderRegistry([new OllamaProviderAdapter(primary, {}, ['two']), remote]);
  const result = registry.runTask('ollama', { task: 'financial-assistant', model: 'two', context: {
    question: 'Explica el gasto sintético.',
    summary: { currency: 'EUR', startDate: '2026-01-01', endDate: '2026-01-31', incomeMinor: 0, expenseMinor: 0,
      savingsMinor: 0, savingsRatePercent: null, transactionCount: 0, excludedTransferCount: 0, unconvertedTransactionCount: 0, warnings: [] },
    expensesByCategory: [],
  } });
  if (statusCode === 200) await expect(result).resolves.toMatchObject({ task: 'financial-assistant', text: 'Respuesta sintética.' });
  else await expect(result).rejects.toThrow();
  expect(sent).toEqual([{ model: 'two', url: 'http://127.0.0.1:11434/api/chat' }]);
  expect(remote.generateText).not.toHaveBeenCalled();
});
