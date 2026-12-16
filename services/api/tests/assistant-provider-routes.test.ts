import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import { AiProviderCancelledError, type AiProviderAdapter, type ProviderGenerationRequest } from '../src/ai-provider.js';
import { config, createRepository, createTestApp, cleanupTestApps } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

function deferredVoid() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

describe('AI provider routes', () => {
  it('requires provider selection while AI remains disabled by default', async () => {
    const app = await createTestApp();
    const status = await app.inject({ method: 'GET', url: '/api/v1/assistant/status' });
    const chat = await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload: {} });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ enabled: false, status: 'disabled', defaultProvider: null, selectionRequired: true });
    expect(chat.statusCode).toBe(400);
  });

  it('requires an explicit provider and keeps OpenAI requests isolated from financial repositories', async () => {
    let capturedRequest: ProviderGenerationRequest | undefined;
    const openAi: AiProviderAdapter = {
      id: 'openai',
      label: 'OpenAI API',
      capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
      status: vi.fn(async () => ({
        id: 'openai' as const, label: 'OpenAI API', status: 'available' as const,
        configured: true, model: 'synthetic-openai-model', models: [{ id: 'synthetic-openai-model', status: 'available' as const, capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false }, capabilitySupport: { streaming: 'unverified' as const, structuredOutput: 'unverified' as const, toolCalling: 'unverified' as const } }],
        capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
      })),
      generateText: vi.fn(async (request: ProviderGenerationRequest) => {
        capturedRequest = request;
        return { provider: 'openai' as const, model: 'synthetic-openai-model', text: 'Explicación pública sintética.' };
      }),
    };
    const registry = new AiProviderRegistry([openAi]);
    const repository = createRepository();
    const app = await createTestApp(repository, config, undefined, registry);
    const status = await app.inject({ method: 'GET', url: '/api/v1/assistant/status' });
    const noProvider = await app.inject({
      method: 'POST', url: '/api/v1/assistant/chat',
      payload: { question: 'Explica el concepto de presupuesto.' },
    });
    const noConfirmation = await app.inject({
      method: 'POST', url: '/api/v1/assistant/chat',
      payload: { provider: 'openai', model: 'synthetic-openai-model', question: 'Explica el concepto de presupuesto.' },
    });
    const unapprovedModel = await app.inject({
      method: 'POST', url: '/api/v1/assistant/chat',
      payload: {
        provider: 'openai', model: 'unapproved-model',
        publicDataConfirmed: true, question: 'Explica un concepto general.',
      },
    });
    const response = await app.inject({
      method: 'POST', url: '/api/v1/assistant/chat',
      payload: {
        provider: 'openai',
        model: 'synthetic-openai-model',
        publicDataConfirmed: true,
        question: 'Explica públicamente la diferencia entre presupuesto y gasto.',
      },
    });

    expect(status.json()).toMatchObject({
      defaultProvider: null,
      selectionRequired: true,
      providers: [{ id: 'openai', status: 'available', model: 'synthetic-openai-model', models: [{ id: 'synthetic-openai-model', status: 'available' as const, capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false }, capabilitySupport: { streaming: 'unverified' as const, structuredOutput: 'unverified' as const, toolCalling: 'unverified' as const } }] }],
    });
    expect(noProvider.statusCode).toBe(400);
    expect(noConfirmation.statusCode).toBe(400);
    expect(unapprovedModel.statusCode).toBe(400);
    expect(unapprovedModel.json().error.code).toBe('AI_MODEL_NOT_ALLOWED');
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      provider: 'openai',
      model: 'synthetic-openai-model',
      context: 'public-only',
      answer: 'Explicación pública sintética.',
    });
    expect(capturedRequest?.segments).toEqual([{
      task: 'public-assistant', purpose: 'public-general-assistant',
      content: 'Explica públicamente la diferencia entre presupuesto y gasto.',
      classification: 'public',
      trust: 'untrusted',
      source: 'user-input',
    }]);
    expect(repository.listAccounts).not.toHaveBeenCalled();
    expect(repository.listCategories).not.toHaveBeenCalled();
    expect(repository.listTransactions).not.toHaveBeenCalled();
  });

  it('applies the configured per-process OpenAI request ceiling', async () => {
    const openAi: AiProviderAdapter = {
      id: 'openai',
      label: 'OpenAI API',
      capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
      status: vi.fn(async () => ({
        id: 'openai' as const, label: 'OpenAI API', status: 'available' as const,
        configured: true, model: 'synthetic-openai-model', models: [{ id: 'synthetic-openai-model', status: 'available' as const, capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false }, capabilitySupport: { streaming: 'unverified' as const, structuredOutput: 'unverified' as const, toolCalling: 'unverified' as const } }],
        capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
      })),
      generateText: vi.fn(async () => ({
        provider: 'openai' as const, model: 'synthetic-openai-model', text: 'Respuesta pública.',
      })),
    };
    const registry = new AiProviderRegistry([openAi]);
    const app = await createTestApp(createRepository(), {
      ...config, openAiMaxRequestsPerMinute: 1,
    }, undefined, registry);
    const payload = {
      provider: 'openai',
      model: 'synthetic-openai-model',
      publicDataConfirmed: true,
      question: 'Explica un concepto público.',
    };
    const privateQuestion = await app.inject({
      method: 'POST', url: '/api/v1/assistant/chat',
      payload: { ...payload, question: 'My income is $3,200 and my expenses are $2,750.' },
    });
    const first = await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload });
    const second = await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload });

    expect(privateQuestion.statusCode).toBe(422);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);
    expect(second.headers['retry-after']).toBeTruthy();
    expect(second.json().error.code).toBe('AI_PROVIDER_RATE_LIMITED');
    expect(openAi.generateText).toHaveBeenCalledTimes(1);
  });

  it('limits concurrent OpenAI requests and releases admission slots after completion', async () => {
    let releaseGeneration!: () => void;
    const generationGate = new Promise<void>((resolve) => { releaseGeneration = resolve; });
    const openAi: AiProviderAdapter = {
      id: 'openai',
      label: 'OpenAI API',
      capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
      status: vi.fn(async () => ({
        id: 'openai' as const, label: 'OpenAI API', status: 'available' as const,
        configured: true, model: 'synthetic-openai-model', models: [{ id: 'synthetic-openai-model', status: 'available' as const, capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false }, capabilitySupport: { streaming: 'unverified' as const, structuredOutput: 'unverified' as const, toolCalling: 'unverified' as const } }],
        capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
      })),
      generateText: vi.fn(async () => {
        await generationGate;
        return { provider: 'openai' as const, model: 'synthetic-openai-model', text: 'Respuesta pública.' };
      }),
    };
    const app = await createTestApp(createRepository(), config, undefined, new AiProviderRegistry([openAi]));
    const payload = { provider: 'openai', model: 'synthetic-openai-model', publicDataConfirmed: true, question: 'Explica un concepto público.' };
    const first = app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload });
    const second = app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload });
    await vi.waitFor(() => expect(openAi.generateText).toHaveBeenCalledTimes(2));
    const thirdResponse = await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload });

    expect(thirdResponse.statusCode).toBe(429);
    expect(thirdResponse.headers['retry-after']).toBe('1');
    expect(openAi.generateText).toHaveBeenCalledTimes(2);
    releaseGeneration();
    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    expect(firstResponse.statusCode).toBe(200);
    expect(secondResponse.statusCode).toBe(200);
  });

  it('releases OpenAI admission capacity after a provider failure', async () => {
    let fail = true;
    const openAi: AiProviderAdapter = {
      id: 'openai',
      label: 'OpenAI API',
      capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
      status: vi.fn(async () => ({
        id: 'openai' as const, label: 'OpenAI API', status: 'configured' as const,
        configured: true, model: 'synthetic-openai-model', models: [{ id: 'synthetic-openai-model', status: 'available' as const, capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false }, capabilitySupport: { streaming: 'unverified' as const, structuredOutput: 'unverified' as const, toolCalling: 'unverified' as const } }],
        capabilities: { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false },
      })),
      generateText: vi.fn(async () => {
        if (fail) throw new Error('synthetic-openai-upstream-secret-detail');
        return { provider: 'openai' as const, model: 'synthetic-openai-model', text: 'Respuesta pública.' };
      }),
    };
    const app = await createTestApp(createRepository(), {
      ...config, openAiMaxRequestsPerMinute: 2,
    }, undefined, new AiProviderRegistry([openAi]));
    const payload = {
      provider: 'openai',
      model: 'synthetic-openai-model',
      publicDataConfirmed: true,
      question: 'Explica un concepto público.',
    };

    const failed = await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload });
    fail = false;
    const recovered = await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload });

    expect(failed.statusCode).toBe(502);
    expect(failed.json().error.code).toBe('UPSTREAM_FAILURE');
    expect(failed.body).not.toContain('synthetic-openai-upstream-secret-detail');
    expect(recovered.statusCode).toBe(200);
    expect(openAi.generateText).toHaveBeenCalledTimes(2);
  });
  it('cancels the provider on HTTP disconnect and releases its slot only when it settles', async () => {
    let cancellationObserved = false;
    const letCancelledRequestSettle = deferredVoid();
    const releaseSecondRequest = deferredVoid();
    const capabilities = { textGeneration: true, streaming: false, structuredOutput: false, toolCalling: false };
    const capabilitySupport = { streaming: 'unverified', structuredOutput: 'unverified', toolCalling: 'unverified' } as const;
    const model = 'synthetic-openai-model';
    let calls = 0;
    const openAi: AiProviderAdapter = {
      id: 'openai',
      label: 'OpenAI API',
      capabilities,
      status: async () => ({
        id: 'openai', label: 'OpenAI API', status: 'available', configured: true, model, capabilities,
        models: [{ id: model, status: 'available', capabilities, capabilitySupport }],
      }),
      generateText: vi.fn(async (_request, signal) => {
        const call = ++calls;
        if (call === 1) {
          if (!signal) throw new Error('Expected the request cancellation signal');
          const onCancel = () => { cancellationObserved = true; };
          if (signal.aborted) onCancel();
          else signal.addEventListener('abort', onCancel, { once: true });
          await letCancelledRequestSettle.promise;
          throw new AiProviderCancelledError();
        }
        if (call === 2) await releaseSecondRequest.promise;
        return { provider: 'openai' as const, model, text: 'Respuesta pública.' };
      }),
    };
    const app = await createTestApp(createRepository(), config, undefined, new AiProviderRegistry([openAi]));
    const base = await app.listen({ host: '127.0.0.1', port: 0 });
    const url = '/api/v1/assistant/chat';
    const payload = { provider: 'openai', model, publicDataConfirmed: true, question: 'Explica un concepto público.' };
    const controller = new AbortController();
    const disconnected = fetch(base + url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal,
    }).then((response) => response.status, (error: unknown) => error instanceof Error ? error.name : error);
    let second: PromiseLike<{ statusCode: number }> | undefined;
    try {
      await vi.waitFor(() => expect(openAi.generateText).toHaveBeenCalledTimes(1));
      controller.abort();
      expect(await disconnected).toBe('AbortError');
      await vi.waitFor(() => expect(cancellationObserved).toBe(true));
      second = app.inject({ method: 'POST', url, payload }).then((response) => response);
      await vi.waitFor(() => expect(openAi.generateText).toHaveBeenCalledTimes(2));

      const whileSettling = await app.inject({ method: 'POST', url, payload });
      expect(whileSettling.statusCode).toBe(429);
      expect(openAi.generateText).toHaveBeenCalledTimes(2);

      letCancelledRequestSettle.resolve();
      await vi.waitFor(async () => {
        const recovered = await app.inject({ method: 'POST', url, payload });
        expect(recovered.statusCode).toBe(200);
      });
      expect(openAi.generateText).toHaveBeenCalledTimes(3);
    } finally {
      controller.abort();
      letCancelledRequestSettle.resolve();
      releaseSecondRequest.resolve();
      await disconnected;
      await second;
    }
  });
});
