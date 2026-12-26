import { describe, expect, it, vi } from 'vitest';
import { LocalAiClient } from '../src/local-ai.js';
import { generateLocalProviderText } from '../src/local-ai-provider.js';
import { LocalAiContextBudgetError, LocalAiUnavailableError } from '../src/local-ai-types.js';
import { PrivacyPolicyViolationError } from '../src/privacy-policy.js';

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

  it('blocks sensitive backend instructions before contacting Ollama', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const client = new LocalAiClient(config, fetcher);
    await expect(generateLocalProviderText(client, {
      purpose: 'public-synthetic-test',
      model: config.model,
      instructions: 'OPENAI_API_KEY=synthetic-secret-value-123456',
      segments: [{
        content: 'Public synthetic question.',
        classification: 'public',
        trust: 'untrusted',
        source: 'user-input',
      }],
      maxOutputTokens: 128,
    })).rejects.toBeInstanceOf(PrivacyPolicyViolationError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

it.each(['scope', 'remote-alias'])('checks %s again after admission and before sending a private prompt', async change => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ models: [{ name: config.model }] }))
    .mockResolvedValueOnce(Response.json({ models: [{ name: config.model, ...(change === 'remote-alias' ? { remote_host: 'other' } : {}) }] }));
  const beforeLocalSend = vi.fn(async () => { throw new LocalAiUnavailableError(); });
  const client = new LocalAiClient(config, fetcher);
  await expect(generateLocalProviderText(client, {
    purpose: 'financial-explanation', model: config.model, instructions: 'Devuelve únicamente JSON',
    segments: [{ content: 'private-marker', classification: 'personal', trust: 'untrusted', source: 'user-input' }],
    maxOutputTokens: 128, beforeLocalSend,
  })).rejects.toThrow();
  expect(beforeLocalSend).toHaveBeenCalledTimes(change === 'scope' ? 1 : 0);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(fetcher.mock.calls)).not.toContain('private-marker');
});
