import { describe, expect, it, vi } from 'vitest';
import { LocalAiClient } from '../src/local-ai.js';
import { generateLocalProviderText } from '../src/local-ai-provider.js';
import { LocalAiContextBudgetError, LocalAiUnavailableError } from '../src/local-ai-types.js';

const config = { enabled: true, baseURL: 'http://127.0.0.1:11434', model: 'synthetic-model', timeoutMs: 1_000, maxContextChars: 2_000 };

describe('Ollama provider adapter contract', () => {
  it('rejects generic local provider requests for an unselected model or oversized segment', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const client = new LocalAiClient(config, fetcher);
    const request = {
      purpose: 'local-synthetic-explanation',
      model: 'unapproved-model',
      instructions: 'Explica el concepto de forma neutral.',
      segments: [{
        content: 'Texto de prueba sintético.',
        classification: 'synthetic' as const,
        trust: 'untrusted' as const,
        source: 'user-input' as const,
      }],
      maxOutputTokens: 128,
    };
    await expect(generateLocalProviderText(client, request)).rejects.toBeInstanceOf(LocalAiUnavailableError);
    expect(fetcher).not.toHaveBeenCalled();

    await expect(generateLocalProviderText(client, {
      ...request,
      model: config.model,
      segments: [{ ...request.segments[0]!, content: 'x'.repeat(config.maxContextChars + 1) }],
    })).rejects.toBeInstanceOf(LocalAiContextBudgetError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
