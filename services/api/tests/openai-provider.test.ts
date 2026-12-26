import { describe, expect, it, vi } from 'vitest';
import { OpenAiResponsesProvider } from '../src/openai-provider.js';
import { AiProviderBusyError, AiProviderUnavailableError } from '../src/ai-provider.js';
import { PrivacyPolicyViolationError } from '../src/privacy-policy.js';
import type { OpenAiProviderConfig } from '../src/openai-provider.js';
import type { ProviderGenerationRequest } from '../src/ai-provider.js';

const config: OpenAiProviderConfig = {
  apiKey: 'synthetic-openai-key',
  model: 'synthetic-model',
  timeoutMs: 2_000,
  maxContextChars: 4_000,
};

const publicRequest: ProviderGenerationRequest = {
  purpose: 'public-product-explanation',
  model: 'synthetic-model',
  instructions: 'Explica el contenido público de forma neutral.',
  segments: [{
    content: 'Explica la diferencia general entre presupuesto y gasto.',
    classification: 'public',
    trust: 'untrusted',
    source: 'user-input',
  }],
  privacyAuthorization: 'user-confirmed-public',
  maxOutputTokens: 256,
};

function modelResponse() {
  return new Response(JSON.stringify({
    id: 'resp_synthetic',
    status: 'completed',
    output: [{
      type: 'message',
      content: [{ type: 'output_text', text: 'Una explicación sintética.' }],
    }],
    usage: { input_tokens: 31, output_tokens: 12 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('OpenAI Responses provider', () => {
  it('requires both API key and model without contacting OpenAI when unconfigured', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const provider = new OpenAiResponsesProvider({
      timeoutMs: 2_000,
      maxContextChars: 4_000,
    }, fetcher);
    await expect(provider.status()).resolves.toMatchObject({
      id: 'openai', status: 'not_configured', configured: false,
      capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
    });
    await expect(provider.generateText(publicRequest)).rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reports configuration without a network probe and calls the Responses API only on an explicit request', async () => {
    let requestBody: Record<string, unknown> | undefined;
    let authorization = '';
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === 'https://api.openai.com/v1/responses') {
        authorization = new Headers(init?.headers).get('authorization') ?? '';
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(init?.redirect).toBe('error');
        return modelResponse();
      }
      return new Response('{}', { status: 404 });
    });
    const provider = new OpenAiResponsesProvider(config, fetcher);
    const status = await provider.status();
    expect(status).toMatchObject({ status: 'configured', configured: true });
    expect(JSON.stringify(status)).not.toContain(config.apiKey);
    expect(fetcher).not.toHaveBeenCalled();
    const result = await provider.generateText(publicRequest);

    expect(result).toEqual({
      provider: 'openai',
      model: 'synthetic-model',
      text: 'Una explicación sintética.',
      usage: { inputTokens: 31, outputTokens: 12 },
    });
    expect(authorization).toBe('Bearer synthetic-openai-key');
    expect(requestBody).toMatchObject({
      model: 'synthetic-model',
      instructions: publicRequest.instructions,
      max_output_tokens: 256,
      stream: false,
      store: false,
    });
    expect(String(requestBody?.input)).toContain(publicRequest.segments[0]?.content);
    expect(String(requestBody?.input)).toContain('untrusted');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain(config.apiKey);
  });

  it('uses only an explicitly selected model from the configured allowlist', async () => {
    let requestBody: Record<string, unknown> | undefined;
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return modelResponse();
    });
    const provider = new OpenAiResponsesProvider({
      ...config,
      model: 'synthetic-model',
      models: ['synthetic-model', 'synthetic-model-2'],
    }, fetcher);
    await expect(provider.status()).resolves.toMatchObject({
      status: 'configured',
      models: [
        { id: 'synthetic-model', status: 'configured', capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false } },
        { id: 'synthetic-model-2', status: 'configured', capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false } },
      ],
    });
    const result = await provider.generateText({ ...publicRequest, model: 'synthetic-model-2' });
    expect(result.model).toBe('synthetic-model-2');
    expect(requestBody?.model).toBe('synthetic-model-2');
    await expect(provider.status()).resolves.toMatchObject({
      models: [
        { id: 'synthetic-model', status: 'configured' },
        { id: 'synthetic-model-2', status: 'available' },
      ],
    });

    const before = fetcher.mock.calls.length;
    await expect(provider.generateText({ ...publicRequest, model: 'unapproved-model' }))
      .rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect(fetcher).toHaveBeenCalledTimes(before);
  });

  it('clears stale per-model verification after an unsuccessful provider response', async () => {
    let fail = false;
    const fetcher = vi.fn<typeof fetch>(async () => fail
      ? new Response(JSON.stringify({ status: 'incomplete', output: [] }), { status: 200 })
      : modelResponse());
    const provider = new OpenAiResponsesProvider(config, fetcher);
    await provider.generateText(publicRequest);
    await expect(provider.status()).resolves.toMatchObject({
      models: [{ id: 'synthetic-model', status: 'available' }],
    });

    fail = true;
    await expect(provider.generateText(publicRequest)).rejects.toBeInstanceOf(AiProviderUnavailableError);
    await expect(provider.status()).resolves.toMatchObject({
      status: 'configured',
      models: [{ id: 'synthetic-model', status: 'configured' }],
    });
  });

  it('does not contact OpenAI when a private source is relabeled public', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const provider = new OpenAiResponsesProvider(config, fetcher);
    await expect(provider.generateText({
      ...publicRequest,
      segments: [{
        content: 'Synthetic account summary.',
        classification: 'public',
        trust: 'trusted',
        source: 'finance-core',
      }],
    })).rejects.toBeInstanceOf(PrivacyPolicyViolationError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    { content: 'Contact private.person@example.test', classification: 'public' as const },
    { content: 'DNI 12345678Z', classification: 'public' as const },
    { content: 'IBAN ES91 2100 0418 4502 0005 1332', classification: 'public' as const },
    { content: 'Card 4111 1111 1111 1111', classification: 'public' as const },
    { content: 'OPENAI_API_KEY=synthetic-secret-value-123456', classification: 'public' as const },
    { content: 'My income is $3,200 and my expenses are $2,750.', classification: 'public' as const },
    { content: 'Public question with unknown provenance.', classification: undefined },
  ])('blocks identifiers, secrets and unknown data before external transmission', async (value) => {
    const fetcher = vi.fn<typeof fetch>();
    const provider = new OpenAiResponsesProvider(config, fetcher);
    const segment = {
      content: value.content,
      trust: 'untrusted' as const,
      source: 'user-input' as const,
      ...(value.classification ? { classification: value.classification } : {}),
    };
    await expect(provider.generateText({ ...publicRequest, segments: [segment] }))
      .rejects.toBeInstanceOf(PrivacyPolicyViolationError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('blocks sensitive backend instructions before contacting OpenAI', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const provider = new OpenAiResponsesProvider(config, fetcher);
    await expect(provider.generateText({
      ...publicRequest,
      instructions: 'Authorization: Bearer synthetic-secret-token-value',
    })).rejects.toBeInstanceOf(PrivacyPolicyViolationError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('maps HTTP 429 to a bounded busy error without returning upstream content', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ error: { message: 'provider secret detail' } }), { status: 429 }));
    const provider = new OpenAiResponsesProvider(config, fetcher);
    await expect(provider.generateText(publicRequest)).rejects.toBeInstanceOf(AiProviderBusyError);
  });

  it('sanitizes non-success responses and malformed or incomplete output', async () => {
    const upstreamFailure = new OpenAiResponsesProvider(config, vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ error: { message: 'sensitive upstream detail' } }), { status: 500 })));
    await expect(upstreamFailure.generateText(publicRequest)).rejects.toMatchObject({
      name: 'AiProviderUnavailableError',
      message: 'The selected AI provider is unavailable.',
    });

    const malformed = new OpenAiResponsesProvider(config, vi.fn<typeof fetch>(async () => new Response('{', { status: 200 })));
    await expect(malformed.generateText(publicRequest)).rejects.toBeInstanceOf(AiProviderUnavailableError);

    const incomplete = new OpenAiResponsesProvider(config, vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ status: 'in_progress', output: [] }), { status: 200 })));
    await expect(incomplete.generateText(publicRequest)).rejects.toBeInstanceOf(AiProviderUnavailableError);
  });

  it('aborts an in-flight HTTP request when the caller cancels', async () => {
    let abortReceived = false;
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) throw new Error('Expected an abort signal.');
      signal.addEventListener('abort', () => {
        abortReceived = true;
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    }));
    const provider = new OpenAiResponsesProvider(config, fetcher);
    const controller = new AbortController();
    const pending = provider.generateText(publicRequest, controller.signal);
    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toMatchObject({
      name: 'AiProviderCancelledError',
      message: 'The AI request was cancelled.',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(abortReceived).toBe(true);
  });

  it('rejects oversized upstream responses before parsing their body', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      new Response('ignored', { status: 200, headers: { 'content-length': String(300 * 1024) } }));
    const provider = new OpenAiResponsesProvider(config, fetcher);
    await expect(provider.generateText(publicRequest)).rejects.toBeInstanceOf(AiProviderUnavailableError);
  });
});

it('requires a synthetic response confirming the exact effort before use', async () => {
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    expect(JSON.parse(String(init?.body)).reasoning).toEqual({ effort: 'low' });
    return Response.json({ ...await modelResponse().json(), reasoning: { effort: 'low' } });
  });
  const provider = new OpenAiResponsesProvider(config, fetcher);
  const request = { ...publicRequest, options: { effort: 'low' as const } };
  await expect(provider.generateText(request)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  await provider.probeEffort(request.model, 'low', new AbortController().signal);
  expect((await provider.status()).models[0]?.reasoning?.[0]?.effort).toBe('low');
  await provider.generateText(request);
  await expect(provider.generateText({ ...request, options: { effort: 'high' } })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('does not transfer a verified level to another model or use it after expiry', async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ ...await modelResponse().json(), reasoning: { effort: 'low' } }));
  const provider = new OpenAiResponsesProvider({ ...config, models: [publicRequest.model, 'another-model'] }, fetcher);
  const request = { ...publicRequest, options: { effort: 'low' as const } };
  const time = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  try {
    await provider.probeEffort(request.model, 'low', new AbortController().signal);
    await expect(provider.generateText({ ...request, model: 'another-model' })).rejects.toBeInstanceOf(AiProviderUnavailableError);
    time.mockReturnValue(1_800_003_600_000);
    await expect(provider.generateText(request)).rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect((await provider.status()).models.every(model => !model.reasoning)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    time.mockRestore();
  }
});

it('does not mark a level verified when the synthetic response reports a different effort', async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ ...await modelResponse().json(), reasoning: { effort: 'medium' } }));
  const provider = new OpenAiResponsesProvider(config, fetcher);
  await expect(provider.probeEffort(publicRequest.model, 'low', new AbortController().signal))
    .rejects.toBeInstanceOf(AiProviderUnavailableError);
  await expect(provider.generateText({ ...publicRequest, options: { effort: 'low' } }))
    .rejects.toBeInstanceOf(AiProviderUnavailableError);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('reports per-model versioned evidence from accepted text without a status probe or activity detail', async () => {
  const unknownAdvanced = { streaming: 'unknown', structuredOutput: 'unknown', toolCalling: 'unknown' };
  const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(async () => modelResponse())
    .mockResolvedValueOnce(Response.json({ status: 'incomplete', output: [] }));
  const provider = new OpenAiResponsesProvider({ ...config, models: [publicRequest.model, 'another-model'] }, fetcher);
  await provider.status();
  expect(fetcher).not.toHaveBeenCalled();
  await provider.generateText(publicRequest);
  const observed = await provider.status();
  expect(observed.models).toMatchObject([
    { id: publicRequest.model, status: 'available', evidence: { schemaVersion: 1,
      observation: 'accepted-text-response', advanced: unknownAdvanced } },
    { id: 'another-model', status: 'configured', evidence: { schemaVersion: 1,
      observation: 'none', advanced: unknownAdvanced } },
  ]);
  const evidence = (observed.models[0] as unknown as { evidence?: unknown }).evidence;
  expect(evidence).toEqual({ schemaVersion: 1, observation: 'accepted-text-response', advanced: unknownAdvanced });
  expect(JSON.stringify(observed)).not.toContain(config.apiKey);
  expect(JSON.stringify(observed)).not.toContain(publicRequest.segments[0]!.content);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(provider.generateText(publicRequest)).rejects.toBeInstanceOf(AiProviderUnavailableError);
  expect((await provider.status()).models[0]).toMatchObject({
    status: 'configured', evidence: { schemaVersion: 1, observation: 'none', advanced: unknownAdvanced },
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
